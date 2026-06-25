import { CurrencyPipe, DatePipe, DecimalPipe } from '@angular/common';
import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  FormBuilder,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { forkJoin, interval, startWith, switchMap } from 'rxjs';

import { ApiService } from './api.service';
import { AuditEvent, Position, User } from './models';

@Component({
  selector: 'app-root',
  imports: [ReactiveFormsModule, CurrencyPipe, DecimalPipe, DatePipe],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit {
  private readonly api = inject(ApiService);
  private readonly formBuilder = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  readonly apiHealthy = signal(false);
  readonly loading = signal(true);
  readonly submitting = signal(false);
  readonly closing = signal(false);
  readonly error = signal('');
  readonly user = signal<User | null>(null);
  readonly positions = signal<Position[]>([]);
  readonly selectedPosition = signal<Position | null>(null);
  readonly events = signal<AuditEvent[]>([]);

  readonly positionForm = this.formBuilder.nonNullable.group({
    depositAmount: [
      '1000.00',
      [Validators.required, Validators.pattern(/^\d+(\.\d{1,18})?$/)],
    ],
    targetLeverage: [
      2,
      [Validators.required, Validators.min(1), Validators.max(3)],
    ],
  });

  readonly deposit = computed(() =>
    Number(this.selectedPosition()?.depositAmount ?? 0),
  );
  readonly leverage = computed(() =>
    Number(this.selectedPosition()?.targetLeverage ?? 1),
  );
  readonly expectedExposure = computed(
    () => this.deposit() * this.leverage(),
  );
  readonly expectedDebt = computed(
    () => this.expectedExposure() - this.deposit(),
  );
  readonly progress = computed(() =>
    this.statusProgress(this.selectedPosition()?.status),
  );

  ngOnInit(): void {
    this.restoreUser();
    this.checkHealth();
    this.loadPositions();

    interval(3000)
      .pipe(
        startWith(0),
        switchMap(() => {
          const position = this.selectedPosition();
          return position
            ? forkJoin({
                position: this.api.getPosition(position.id),
                events: this.api.getEvents(position.id),
              })
            : [];
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          if (!result || Array.isArray(result)) {
            return;
          }
          this.selectedPosition.set(result.position);
          this.events.set(result.events);
          this.replacePosition(result.position);
        },
        error: (error) => this.showError(error),
      });
  }

  createUser(): void {
    this.error.set('');
    this.api.createUser().subscribe({
      next: (user) => {
        this.user.set(user);
        localStorage.setItem('rwa-user-id', user.id);
      },
      error: (error) => this.showError(error),
    });
  }

  createPosition(): void {
    if (this.positionForm.invalid || this.submitting()) {
      this.positionForm.markAllAsTouched();
      return;
    }

    const user = this.user();
    if (!user) {
      this.error.set('Create a test identity before opening a position.');
      return;
    }

    this.error.set('');
    this.submitting.set(true);
    const value = this.positionForm.getRawValue();

    this.api
      .createPosition(
        {
          userId: user.id,
          asset: 'MOCK_PRIVATE_CREDIT',
          depositAmount: value.depositAmount,
          targetLeverage: value.targetLeverage,
        },
        crypto.randomUUID(),
      )
      .subscribe({
        next: (position) => {
          this.positions.update((positions) => [position, ...positions]);
          this.selectPosition(position);
          this.submitting.set(false);
        },
        error: (error) => {
          this.submitting.set(false);
          this.showError(error);
        },
      });
  }

  selectPosition(position: Position): void {
    this.selectedPosition.set(position);
    this.events.set([]);
    localStorage.setItem('rwa-position-id', position.id);

    forkJoin({
      position: this.api.getPosition(position.id),
      events: this.api.getEvents(position.id),
    }).subscribe({
      next: (result) => {
        this.selectedPosition.set(result.position);
        this.events.set(result.events);
        this.replacePosition(result.position);
      },
      error: (error) => this.showError(error),
    });
  }

  requestClose(): void {
    const position = this.selectedPosition();
    if (
      !position ||
      position.closeRequested ||
      position.status === 'CLOSED' ||
      this.closing()
    ) {
      return;
    }

    if (!window.confirm('Request an unwind for this position?')) {
      return;
    }

    this.closing.set(true);
    this.api.closePosition(position.id).subscribe({
      next: () => {
        this.closing.set(false);
        this.refreshSelectedPosition();
      },
      error: (error) => {
        this.closing.set(false);
        this.showError(error);
      },
    });
  }

  statusLabel(status: Position['status']): string {
    return status.replaceAll('_', ' ').toLowerCase();
  }

  eventLabel(event: string): string {
    return event.replaceAll('_', ' ').toLowerCase();
  }

  isDangerStatus(status: Position['status']): boolean {
    return status === 'FAILED' || status === 'MANUAL_REVIEW';
  }

  trackPosition(_index: number, position: Position): string {
    return position.id;
  }

  trackEvent(_index: number, event: AuditEvent): string {
    return event.id;
  }

  private restoreUser(): void {
    const userId = localStorage.getItem('rwa-user-id');
    if (userId) {
      this.user.set({ id: userId, createdAt: '' });
    }
  }

  private checkHealth(): void {
    this.api
      .health()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => this.apiHealthy.set(true),
        error: () => this.apiHealthy.set(false),
      });
  }

  private loadPositions(): void {
    this.loading.set(true);
    this.api.listPositions(this.user()?.id).subscribe({
      next: (positions) => {
        this.positions.set(positions);
        const storedId = localStorage.getItem('rwa-position-id');
        const selected =
          positions.find((position) => position.id === storedId) ?? positions[0];
        if (selected) {
          this.selectPosition(selected);
        }
        this.loading.set(false);
      },
      error: (error) => {
        this.loading.set(false);
        this.showError(error);
      },
    });
  }

  private refreshSelectedPosition(): void {
    const position = this.selectedPosition();
    if (!position) {
      return;
    }

    forkJoin({
      position: this.api.getPosition(position.id),
      events: this.api.getEvents(position.id),
    }).subscribe({
      next: (result) => {
        this.selectedPosition.set(result.position);
        this.events.set(result.events);
        this.replacePosition(result.position);
      },
      error: (error) => this.showError(error),
    });
  }

  private replacePosition(updated: Position): void {
    this.positions.update((positions) =>
      positions.map((position) =>
        position.id === updated.id ? updated : position,
      ),
    );
  }

  private statusProgress(status?: Position['status']): number {
    const steps: Position['status'][] = [
      'REQUESTED',
      'RESERVING_FUNDS',
      'BRIDGE_FUNDED',
      'SUBSCRIPTION_PENDING',
      'AWAITING_EPOCH',
      'TOKENS_CLAIMED',
      'COLLATERAL_DEPOSITED',
      'STABLECOIN_BORROWED',
      'BRIDGE_REPAID',
      'ACTIVE',
    ];
    if (!status) return 0;
    if (status === 'CLOSED') return 100;
    if (status === 'UNWINDING') return 85;
    const index = steps.indexOf(status);
    return index < 0 ? 15 : ((index + 1) / steps.length) * 100;
  }

  private showError(error: unknown): void {
    if (error instanceof HttpErrorResponse) {
      this.error.set(error.error?.error ?? error.message);
      if (error.status === 0) {
        this.apiHealthy.set(false);
      }
      return;
    }
    this.error.set('Something unexpected happened.');
  }
}

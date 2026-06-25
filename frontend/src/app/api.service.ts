import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import {
  AuditEvent,
  CreatePositionRequest,
  Position,
  User,
} from './models';

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = '/api';

  health() {
    return this.http.get<{ status: string }>(`${this.baseUrl}/health`);
  }

  createUser() {
    return this.http.post<User>(`${this.baseUrl}/users`, {});
  }

  listPositions(userId?: string) {
    const params = userId
      ? new HttpParams().set('userId', userId)
      : undefined;
    return this.http.get<Position[]>(`${this.baseUrl}/positions`, { params });
  }

  createPosition(
    request: CreatePositionRequest,
    idempotencyKey: string,
  ) {
    const headers = new HttpHeaders({
      'idempotency-key': idempotencyKey,
    });
    return this.http.post<Position>(`${this.baseUrl}/positions`, request, {
      headers,
    });
  }

  getPosition(id: string) {
    return this.http.get<Position>(`${this.baseUrl}/positions/${id}`);
  }

  getEvents(id: string) {
    return this.http.get<AuditEvent[]>(
      `${this.baseUrl}/positions/${id}/events`,
    );
  }

  closePosition(id: string) {
    return this.http.post<{
      id: string;
      status: Position['status'];
      closeRequested: boolean;
    }>(`${this.baseUrl}/positions/${id}/close`, {});
  }
}

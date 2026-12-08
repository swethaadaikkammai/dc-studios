import {
  User,
  Booking,
  Team,
  Room,
  ClubSettings,
  AvailabilityResponse,
  AuditLog,
  BoardPermission,
  ReminderStatusResponse,
  ReminderDispatchRecord,
  BookingApproval,
  PasswordResetRequest
} from '../types';

const API_BASE = import.meta.env.VITE_API_URL || 'https://dc-studios.onrender.com/api';
export const HEALTH_URL = `${API_BASE.replace(/\/api\/?$/, '')}/health`;

const RETRYABLE_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524]);
const REQUEST_TIMEOUT_MS = 25000;
const RETRY_DELAY_MS = 5000;

class ApiError extends Error {
  status: number;
  data: any;
  constructor(message: string, status: number, data?: any) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function request<T>(endpoint: string, options: RequestInit = {}, retries = 10): Promise<T> {
  const token = localStorage.getItem('token');
  const headers = new Headers(options.headers || {});

  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const controller = !options.signal ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      headers,
      credentials: 'include',
      signal: options.signal ?? controller?.signal,
    });
  } catch (netErr: any) {
    if (timeoutId) clearTimeout(timeoutId);
    // Auto-retry to handle Render free-tier cold starts and transient mobile network blips
    if (retries > 0) {
      await sleep(RETRY_DELAY_MS);
      return request<T>(endpoint, options, retries - 1);
    }
    throw new ApiError(
      'Server is unreachable after multiple attempts. Please check your internet connection and try again.',
      0,
      { isNetworkError: true }
    );
  }
  if (timeoutId) clearTimeout(timeoutId);

  if (RETRYABLE_STATUSES.has(response.status) && retries > 0) {
    await sleep(RETRY_DELAY_MS);
    return request<T>(endpoint, options, retries - 1);
  }

  if (response.status === 204) {
    return {} as T;
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const errorMsg = data?.detail || data?.message || 'An unexpected error occurred.';
    throw new ApiError(errorMsg, response.status, data);
  }

  return data as T;
}


export const api = {
  // Auth
  login: (username_or_email: string, password: string) =>
    request<{ access_token: string; user: User }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username_or_email, password }),
    }),

  logout: () =>
    request<{ message: string }>('/auth/logout', {
      method: 'POST',
    }),

  getMe: () =>
    request<{ user: User }>('/auth/me'),

  // Teams & Rooms
  getTeams: () => request<Team[]>('/teams'),
  getRooms: () => request<Room[]>('/rooms'),

  // Bookings
  getBookings: (params?: { start_date?: string; end_date?: string; room_id?: number; team_id?: number; status?: string }) => {
    const query = new URLSearchParams();
    if (params?.start_date) query.append('start_date', params.start_date);
    if (params?.end_date) query.append('end_date', params.end_date);
    if (params?.room_id) query.append('room_id', String(params.room_id));
    if (params?.team_id) query.append('team_id', String(params.team_id));
    if (params?.status) query.append('status', params.status);
    const qs = query.toString();
    return request<Booking[]>(`/bookings${qs ? `?${qs}` : ''}`);
  },

  getBooking: (id: number) => request<Booking>(`/bookings/${id}`),

  createBooking: (payload: { team_id: number; room_id: number; start_at: string; end_at: string; purpose?: string; keys_secured?: boolean }) =>
    request<Booking>('/bookings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  cancelBooking: (id: number, reason?: string) =>
    request<{ message: string; booking: Booking; cancellation_whatsapp_url?: string }>(`/bookings/${id}/cancel`, {
      method: 'POST',
      body: reason ? JSON.stringify({ reason }) : undefined,
    }),

  // Availability & Settings
  getAvailability: (roomId: number, targetDate: string) =>
    request<AvailabilityResponse>(`/bookings/availability?room_id=${roomId}&target_date=${targetDate}`),

  getPublicSettings: () => request<ClubSettings>('/bookings/settings'),

  dispatchWhatsAppPass: (bookingId: number) =>
    request<any>(`/bookings/${bookingId}/dispatch-whatsapp`, {
      method: 'POST',
    }),

  // Administration
  getUsers: () => request<User[]>('/admin/users'),

  createUser: (payload: { username: string; email?: string; password: string; role: string; team_id?: number | null; whatsapp_number?: string; whatsapp_number_2?: string; is_active?: boolean }) =>
    request<User>('/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteBookingAdmin: (id: number) =>
    request<{ message: string; booking_id: number }>(`/admin/bookings/${id}`, {
      method: 'DELETE',
    }),

  updateUser: (
    id: number,
    payload: {
      username?: string;
      email?: string;
      role?: string;
      team_id?: number | null;
      whatsapp_number?: string;
      whatsapp_number_2?: string;
      is_active?: boolean;
      password?: string;
    }
  ) =>
    request<User>(`/admin/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteUser: (id: number) =>
    request<{ message: string }>(`/admin/users/${id}`, {
      method: 'DELETE',
    }),

  getSettings: () => request<ClubSettings>('/admin/settings'),

  updateSettings: (payload: Partial<ClubSettings>) =>
    request<ClubSettings>('/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getAuditLogs: (limit = 100, offset = 0) =>
    request<AuditLog[]>(`/admin/audit-logs?limit=${limit}&offset=${offset}`),

  getBoardPermissions: () => request<BoardPermission[]>('/admin/board-permissions'),

  setBoardPermission: (payload: { user_id: number; team_id: number; can_create_booking: boolean; can_cancel_any_booking?: boolean }) =>
    request<BoardPermission>('/admin/board-permissions', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  updateRoom: (id: number, payload: { name?: string; is_active?: boolean }) =>
    request<Room>(`/admin/rooms/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updateTeam: (id: number, payload: { name?: string; is_active?: boolean }) =>
    request<Team>(`/admin/teams/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Reminder System
  getRemindersStatus: () => request<ReminderStatusResponse>('/admin/reminders/status'),

  triggerRemindersCheck: () =>
    request<{ checked_at: string; total_dispatched: number; dispatches: ReminderDispatchRecord[]; message: string }>(
      '/admin/reminders/check',
      { method: 'POST' }
    ),

  updateAdminReminderPhone: (phoneNumber: string, phoneNumber2?: string) =>
    request<{ message: string; admin_id: number; username: string; whatsapp_number: string; whatsapp_number_2?: string }>(
      '/admin/reminders/phone',
      {
        method: 'PATCH',
        body: JSON.stringify({ phone_number: phoneNumber, phone_number_2: phoneNumber2 }),
      }
    ),

  // ── Booking Approvals (Team Head ↔ Admin workflow) ──
  submitBookingRequest: (payload: { team_id: number; room_id: number; start_at: string; end_at: string; purpose?: string; keys_secured?: boolean }) =>
    request<BookingApproval>('/approvals/request', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getMyApprovalRequests: () => request<BookingApproval[]>('/approvals/my-requests'),

  getAllApprovalRequests: (status?: string) => {
    const qs = status ? `?approval_status=${status}` : '';
    return request<BookingApproval[]>(`/approvals${qs}`);
  },

  approveRequest: (approvalId: number) =>
    request<BookingApproval>(`/approvals/${approvalId}/approve`, { method: 'POST' }),

  rejectRequest: (approvalId: number, reason?: string) =>
    request<BookingApproval>(`/approvals/${approvalId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ action: 'REJECT', rejection_reason: reason }),
    }),

  // ── Password Reset (Team Head ↔ Admin) ──
  forgotPassword: (payload: { username: string; contact_phone?: string; note?: string }) =>
    request<{ message: string; request_id: number; admin_whatsapp_url?: string; admin_whatsapp_url_2?: string }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getPasswordResetRequests: (status?: string) => {
    const qs = status ? `?status=${status}` : '';
    return request<PasswordResetRequest[]>(`/admin/password-reset-requests${qs}`);
  },

  resolvePasswordResetRequest: (id: number, payload: { new_password?: string; notes?: string }) =>
    request<{ message: string; request_id: number; username: string; password_updated: boolean }>(
      `/admin/password-reset-requests/${id}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
};

export { ApiError };

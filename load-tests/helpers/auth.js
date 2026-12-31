import http from 'k6/http';
import { BASE_URL, PHONE, PASSWORD } from '../config.js';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function randomPhone() {
  // 11-digit Iranian mobile format (09xxxxxxxxx). Timestamp + random keeps runs distinct.
  const suffix = `${String(Date.now()).slice(-8)}${Math.floor(Math.random() * 10)}`;
  return `09${suffix}`;
}

function randomPassword() {
  return `Lt-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
}

function parseAuth(response, label) {
  if (response.status !== 200 && response.status !== 201) {
    throw new Error(`${label} failed: HTTP ${response.status} ${response.body}`);
  }
  const body = response.json();
  if (!body?.accessToken || !body?.customer?.id) {
    throw new Error(`${label} returned an invalid auth response: ${response.body}`);
  }
  return { accessToken: body.accessToken, customer: body.customer };
}

function signup(phone, password) {
  return http.post(
    `${BASE_URL}/auth/signup`,
    JSON.stringify({ firstName: 'Load', lastName: 'Tester', phone, password }),
    { headers: JSON_HEADERS, tags: { endpoint: 'auth_signup' } },
  );
}

function login(phone, password) {
  return http.post(
    `${BASE_URL}/auth/login`,
    JSON.stringify({ phone, password }),
    { headers: JSON_HEADERS, tags: { endpoint: 'auth_login' } },
  );
}

/**
 * Authenticate once during setup and reuse the returned token for the whole run.
 *
 * - PHONE + PASSWORD provided: log in; if the customer does not exist yet it is created once.
 * - PHONE/PASSWORD omitted: sign up a unique test customer with generated credentials.
 *
 * PHONE and PASSWORD must be provided together. Passwords are never returned to VUs or logs.
 */
export function authenticate() {
  if (PHONE && !PASSWORD) throw new Error('PHONE and PASSWORD must be provided together');
  if (!PHONE && PASSWORD) throw new Error('PHONE and PASSWORD must be provided together');

  const phone = PHONE || randomPhone();
  const password = PASSWORD || randomPassword();

  if (PHONE && PASSWORD) {
    const loginResponse = login(phone, password);
    if (loginResponse.status === 200) return parseAuth(loginResponse, 'login');
    if (loginResponse.status !== 401) {
      throw new Error(`login failed: HTTP ${loginResponse.status} ${loginResponse.body}`);
    }
    const signupResponse = signup(phone, password);
    if (signupResponse.status === 201) return parseAuth(signupResponse, 'signup');
    // The configured customer may have been created by another concurrent run.
    const retry = login(phone, password);
    if (retry.status === 200) return parseAuth(retry, 'login');
    throw new Error(
      `authentication failed for the configured PHONE: login=${loginResponse.status}, signup=${signupResponse.status} ${signupResponse.body}`,
    );
  }

  return parseAuth(signup(phone, password), 'signup');
}

export function authHeaders(token) {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

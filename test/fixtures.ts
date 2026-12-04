// Shared, made-up test data. Never real hosts, users or passwords.
export const GOOD = {
  name: 'Local dev',
  host: 'db.example.com',
  port: 5432,
  database: 'app',
  user: 'app_user',
  auth: { kind: 'password', remember: true },
  tls: { mode: 'verify-full' },
  readOnly: false,
  production: false,
  color: 'blue'
}

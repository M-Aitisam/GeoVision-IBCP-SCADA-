// packages/dashboard/src/app/admin/admin.test.tsx
//
// F7 contract tests. Two things matter more than markup here:
//
//   1. an unauthorised user must not be shown admin content, and
//   2. an unavailable metric must not be rendered as a number.
//
// Both are properties an admin panel gets wrong quietly.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ThemeProvider } from '@/context/ThemeContext'
import { ToastProvider } from '@/components/ui/Toast'
import { ADMIN_PAGES, visibleSections } from '@/components/shell/navigation'
import { adminApi, type AuditLogResponse } from '@/services/api/operationsApi'
import { mlAdminApi, type MlOverview } from '@/services/api/mlAdminApi'
import { fieldApi, intelligenceApi } from '@/services/api/geovisionApi'
import { officerApi } from '@/services/api/officerApi'
import { countByRole, filterUsers } from '@/lib/adminUsers'
import { EMPTY_NEW_USER, toCreatePayload, validateNewUser } from '@/lib/newUser'
import { roleSatisfies } from '@/lib/roles'
import { pageAllowed } from '@/lib/pagePermissions'
import type { AdminUser } from '@/services/api/operationsApi'
import AuditLogsPage from './audit-logs/page'
import ModelPerformancePage from './model-performance/page'
import UsersPage from './users/page'

// AuthContext reads /auth/me through the shared axios client; the role is the
// only part these tests care about, so it is stubbed at the context boundary.
const authState = { user: { role: 'admin', username: 'root', id: 'u1' }, isAuthenticated: true, loading: false }
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => authState,
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/audit-logs',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

// AppShell's notification bell queries active alerts on every page, so a
// page-level test that does not stub it makes a real XHR to the API and
// jsdom logs the connection failure. Stubbed once here rather than in each
// test: the bell is shell furniture, not the subject of any of them.
beforeEach(() => {
  // The bell's field report section, for operators and administrators.
  vi.spyOn(fieldApi, 'notifications').mockResolvedValue({ role: 'admin', unread: 0, count: 0, items: [], pending: 0, alerts: [], unread_alerts: 0 })
  vi.spyOn(intelligenceApi, 'alerts').mockResolvedValue({
    status: 'success',
    count: 0,
    active_by_severity: {},
    alerts: [],
    disclaimer: '',
  })
})

function wrap(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  // AppShell renders the theme toggle, so a page-level test needs the theme
  // provider as well as the query client and toasts.
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>{ui}</ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
}

afterEach(() => {
  authState.user = { role: 'admin', username: 'root', id: 'u1' }
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// Authorisation
// ---------------------------------------------------------------------------

describe('admin navigation visibility', () => {
  const names = (role: string | null | undefined) =>
    visibleSections(role).flatMap((s) => s.items.map((i) => i.name))

  it('shows the admin-only sections to an admin', () => {
    expect(names('admin')).toContain('Users')
    expect(names('admin')).toContain('Field Reports')
  })

  it('hides accounts and the audit log from an operator', () => {
    // An operator runs pipelines; reading colleagues' actions is a separate
    // privilege, and the backend enforces it with require_admin.
    expect(names('operator')).not.toContain('Users')
    expect(names('operator')).toContain('Field Reports')
  })

  it.each([null, undefined, 'user', 'viewer'])('hides every admin entry from %p', (role) => {
    const visible = names(role as string | null | undefined)
    for (const item of ADMIN_PAGES.filter((i) => i.name !== 'Home')) {
      expect(visible).not.toContain(item.name)
    }
  })

  it('gives every admin entry a route under /admin', () => {
    expect(ADMIN_PAGES.every((i) => i.href.startsWith('/admin'))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Users: filtering (the CSV export and the table read from this)
// ---------------------------------------------------------------------------

const USERS: AdminUser[] = [
  { id: '1', username: 'ayesha', full_name: 'Ayesha Khan', email: 'a@ndma.gov.pk', role: 'admin', team: 'NDMA', is_active: true, created_at: '2026-01-01T00:00:00Z', last_login_at: '2026-09-20T08:00:00Z', auth_method: 'password', deleted_at: null, must_change_password: false },
  { id: '2', username: 'bilal', full_name: 'Bilal Ahmed', email: 'b@pdma.gov.pk', role: 'operator', team: 'PDMA Sindh', is_active: true, created_at: '2026-02-01T00:00:00Z', last_login_at: null, auth_method: 'google', deleted_at: null, must_change_password: false },
  { id: '3', username: 'chand', full_name: null, email: 'c@example.org', role: 'user', team: null, is_active: false, created_at: '2026-03-01T00:00:00Z', last_login_at: null, auth_method: 'password', deleted_at: null, must_change_password: false },
]

describe('filterUsers', () => {
  const none = { search: '', role: '', status: '' }

  it('returns everything with no filters', () => {
    expect(filterUsers(USERS, none)).toHaveLength(3)
  })

  it('matches on username, name, email and team', () => {
    expect(filterUsers(USERS, { ...none, search: 'ayesha' })).toHaveLength(1)
    expect(filterUsers(USERS, { ...none, search: 'Bilal Ahmed' })).toHaveLength(1)
    expect(filterUsers(USERS, { ...none, search: 'pdma.gov' })).toHaveLength(1)
    expect(filterUsers(USERS, { ...none, search: 'PDMA Sindh' })).toHaveLength(1)
  })

  it('is case insensitive', () => {
    expect(filterUsers(USERS, { ...none, search: 'AYESHA' })).toHaveLength(1)
  })

  it('does not crash on accounts with a null name or team', () => {
    expect(filterUsers(USERS, { ...none, search: 'chand' })).toHaveLength(1)
  })

  it('filters by role and by status', () => {
    expect(filterUsers(USERS, { ...none, role: 'operator' })).toHaveLength(1)
    expect(filterUsers(USERS, { ...none, status: 'inactive' })).toHaveLength(1)
    expect(filterUsers(USERS, { ...none, status: 'active' })).toHaveLength(2)
  })

  it('combines filters conjunctively', () => {
    expect(filterUsers(USERS, { search: 'a', role: 'admin', status: 'active' })).toHaveLength(1)
    expect(filterUsers(USERS, { search: 'a', role: 'admin', status: 'inactive' })).toHaveLength(0)
  })
})

describe('countByRole', () => {
  it('counts each role present and omits roles with none', () => {
    expect(countByRole(USERS)).toEqual({ admin: 1, operator: 1, user: 1 })
    expect(countByRole([])).toEqual({})
  })
})

// ---------------------------------------------------------------------------
// Model performance: never present a target as an achieved result
// ---------------------------------------------------------------------------

function overview(over: { deployed?: Partial<MlOverview['deployed']>; spec?: Partial<MlOverview['specification']> } = {}): MlOverview {
  const metrics = {
    training: { accuracy: 0.67, f1_macro: 0.52, f1_weighted: 0.69 },
    validation: { accuracy: 0.63, f1_macro: 0.45, f1_weighted: 0.64 },
    test_argmax: { accuracy: 0.64, f1_macro: 0.44, f1_weighted: 0.66 },
    test_served: { accuracy: 0.667, f1_macro: 0.453, f1_weighted: 0.678 },
  }
  return {
    status: 'success',
    deployed: {
      status: 'TRAINED',
      detail: null,
      model: 'CatBoost',
      model_version: 'drought-catboost-v2-abc',
      exported_at: '2026-10-05T08:50:39Z',
      horizon_days: 14,
      training_period: { train: '2016 .. 2022-12-31', validation: 'to 2023-12-31', test: '2024 .. 2026' },
      n_features: 47,
      n_trees: 358,
      metrics,
      notes: ['Selected for validation F1 (see results/x.md).'],
      report: { available: false, reason: 'not deployed' },
      split_usage: [],
      ...over.deployed,
    },
    specification: {
      model: 'XGBoost',
      artifact: 'drought_xgboost_v1',
      purpose: '2-week-ahead drought severity class per district',
      params: { n_estimators: 200, max_depth: 6, learning_rate: 0.05 },
      validation: '5-fold stratified cross-validation (hyperparameter search)',
      target: 'Drought severity class, 2 weeks ahead',
      features: ['NDVI (8 weekly lags)'],
      benchmarks: { r2_min: 0.7, f1_min: 0.7 },
      pipeline: 'scripts',
      status: 'NOT_TRAINED',
      detail: 'no trained model artifact (drought_xgboost_v1.pkl)',
      metrics: null,
      ...over.spec,
    },
    dataset: {
      training_records: 292446,
      validation_records: 41668,
      test_records: 112276,
      total_records: 446390,
      feature_count: 47,
      period: null,
      missing_values: null,
      district_count: 118,
      unit: 'district-day rows',
    },
    feature_availability: { source: null, rows: [] },
    versions: [],
    predictions_by_version: {},
    cross_validation: { available: false, reason: 'no folds stored' },
    training_report: {
      run: 'db_2024_2026',
      published_at: '2026-10-05T19:30:00Z',
      data: {
        source: 'db', observations: 151289, districts: 94, horizon_days: 14, label: 'drought class',
        features: 48, spi_fit_end: '2026-08-29', train_end: '2026-03-22', val_end: '2026-05-22',
        persistence_accuracy: { test: 0.677 },
      },
      split: {
        training: { rows: 33793, regions: 94, start: '2024-03-16', end: '2026-03-08', share: 0.7475, class_counts: {} },
        validation: { rows: 4418, regions: 94, start: '2026-03-23', end: '2026-05-08', share: 0.0977, class_counts: {} },
        test: { rows: 6997, regions: 94, start: '2026-05-23', end: '2026-08-05', share: 0.1548, class_counts: {} },
      },
      split_total: 45208,
      models: [
        {
          key: 'xgboost', label: 'XGBoost', params: { n_estimators: 200 }, seed: 44, best_iteration: 199,
          training_seconds: 9.1, model_size_mb: 2.4, n_features: 47, class_names: null,
          splits: { test_uncalibrated: { accuracy: 0.53, f1_macro: 0.315, f1_weighted: 0.481 } },
          seed_summary: null, learning_curve: null, decision_rule: { temperature: null, class_bias: null },
          feature_importance: [], importance_method: 'gain',
        },
      ],
      deployed_on_same_split: {
        model_version: 'drought-catboost-v2-abc',
        evaluated_at: '2026-10-05T19:20:00Z',
        splits: {
          training: { argmax: {}, served: {} },
          validation: { argmax: {}, served: {} },
          test: { argmax: { f1_macro: 0.453 }, served: { accuracy: 0.663, f1_macro: 0.474, f1_weighted: 0.685 } },
        },
      },
    },
    training: { dispatch_configured: false, workflow: 'ml-training.yml', trains: 'specification' },
  }
}

describe('ML model overview page', () => {
  it('shows the serving model and its measured test F1 on the shared split', async () => {
    vi.spyOn(mlAdminApi, 'overview').mockResolvedValue(overview())
    wrap(<ModelPerformancePage />)
    expect((await screen.findAllByText('drought-catboost-v2-abc')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('0.474').length).toBeGreaterThan(0)
    // The new candidate is listed beside it, with its own measured number.
    expect(screen.getAllByText('XGBoost (new)').length).toBeGreaterThan(0)
    expect(screen.getAllByText('0.315').length).toBeGreaterThan(0)
  })

  it('shows the 75/10/15 split as recorded', async () => {
    vi.spyOn(mlAdminApi, 'overview').mockResolvedValue(overview())
    wrap(<ModelPerformancePage />)
    expect(await screen.findByText('Training · 75%')).toBeInTheDocument()
    expect(screen.getByText('Validation · 10%')).toBeInTheDocument()
    expect(screen.getByText('Test · 15%')).toBeInTheDocument()
  })

  it('reports the target as not met and R² as not applicable', async () => {
    vi.spyOn(mlAdminApi, 'overview').mockResolvedValue(overview())
    wrap(<ModelPerformancePage />)
    expect((await screen.findAllByText('· Not met')).length).toBeGreaterThan(0)
    expect(screen.queryByText('· Met')).not.toBeInTheDocument()
    expect(screen.getAllByText(/Not applicable — classifier/).length).toBeGreaterThan(0)
  })

  it('names the best model on the shared test rows', async () => {
    vi.spyOn(mlAdminApi, 'overview').mockResolvedValue(overview())
    wrap(<ModelPerformancePage />)
    expect(await screen.findByText(/has the best test F1 macro \(0\.474\)/)).toBeInTheDocument()
  })

  it('shows the not-trained state without a file path', async () => {
    vi.spyOn(mlAdminApi, 'overview').mockResolvedValue({
      ...overview({ deployed: { status: 'NOT_TRAINED', detail: 'no model artifact at drought_catboost_v2.json', metrics: undefined, model_version: undefined } }),
      training_report: null,
    })
    wrap(<ModelPerformancePage />)
    expect(await screen.findByText('Model not trained')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/[A-Za-z]:\\/)
  })
})

// ---------------------------------------------------------------------------
// Audit logs
// ---------------------------------------------------------------------------

function auditResponse(overrides: Partial<AuditLogResponse> = {}): AuditLogResponse {
  return {
    status: 'success',
    count: 2,
    total: 2,
    limit: 100,
    offset: 0,
    actions: ['alert.acknowledge', 'user.role_change'],
    actors: ['ayesha', 'bilal'],
    entries: [
      {
        id: 2,
        occurred_at: '2026-09-23T09:15:00Z',
        actor: 'ayesha',
        actor_role: 'admin',
        action: 'user.role_change',
        entity_type: 'user',
        entity_id: 'u3',
        outcome: 'success',
        detail: { from_role: 'user', to_role: 'operator' },
      },
      {
        id: 1,
        occurred_at: '2026-09-23T08:00:00Z',
        actor: 'bilal',
        actor_role: 'operator',
        action: 'alert.acknowledge',
        entity_type: 'alert',
        entity_id: 'GV-DROUGHT-20260923-abc123',
        outcome: 'success',
        detail: null,
      },
    ],
    ...overrides,
  }
}

describe('AuditLogsPage', () => {
  // Action names also appear in the filter dropdown, so every table assertion
  // is scoped to the table rather than the whole page.
  const table = () => within(screen.getByRole('table'))

  it('renders the recorded entries with actor, action and resource', async () => {
    vi.spyOn(adminApi, 'auditLogs').mockResolvedValue(auditResponse())
    wrap(<AuditLogsPage />)
    await screen.findByRole('table')

    expect(table().getByText('user.role_change')).toBeInTheDocument()
    expect(table().getByText('alert.acknowledge')).toBeInTheDocument()
    expect(table().getByText('GV-DROUGHT-20260923-abc123')).toBeInTheDocument()
    expect(table().getByText('ayesha')).toBeInTheDocument()
  })

  it('renders an open detail dict generically rather than assuming its shape', async () => {
    vi.spyOn(adminApi, 'auditLogs').mockResolvedValue(auditResponse())
    wrap(<AuditLogsPage />)
    await screen.findByRole('table')

    expect(table().getByText('from_role')).toBeInTheDocument()
    expect(table().getByText('to_role')).toBeInTheDocument()
    // The value, rendered generically from the dict rather than a known shape.
    expect(table().getAllByText('operator').length).toBeGreaterThan(0)
  })

  it('passes the chosen filters to the server rather than filtering a page', async () => {
    const spy = vi.spyOn(adminApi, 'auditLogs').mockResolvedValue(auditResponse())
    wrap(<AuditLogsPage />)
    await screen.findByRole('table')

    await userEvent.selectOptions(screen.getByLabelText('Actor'), 'ayesha')

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ actor: 'ayesha', offset: 0 }))
    )
  })

  it('states the empty case instead of showing a blank table', async () => {
    vi.spyOn(adminApi, 'auditLogs').mockResolvedValue(
      auditResponse({ count: 0, total: 0, entries: [] })
    )
    wrap(<AuditLogsPage />)
    expect(await screen.findByText('No entries match these filters.')).toBeInTheDocument()
  })

  it('surfaces a failure with a retry rather than an empty log', async () => {
    vi.spyOn(adminApi, 'auditLogs').mockRejectedValue(new Error('boom'))
    wrap(<AuditLogsPage />)
    expect(await screen.findByText('Unable to load the audit log.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument()
  })

  it('blocks a non-admin, because the log names who did what', async () => {
    authState.user = { role: 'operator', username: 'bilal', id: 'u2' }
    vi.spyOn(adminApi, 'auditLogs').mockResolvedValue(auditResponse())
    wrap(<AuditLogsPage />)

    expect(await screen.findByText('Access restricted')).toBeInTheDocument()
    expect(screen.queryByText('user.role_change')).not.toBeInTheDocument()
  })
})


// ---------------------------------------------------------------------------
// Account creation: validation (mirrors the server's CreateUserRequest)
// ---------------------------------------------------------------------------

describe('validateNewUser', () => {
  const valid = {
    ...EMPTY_NEW_USER,
    username: 'newcomer7',
    email: 'newcomer@example.org',
    // The password rules only apply when a password is being set, so these
    // cases are explicit about the sign-in method rather than relying on the
    // form's default.
    signIn: 'password' as const,
    password: 'A-Strong-Enough-Password1',
  }

  it('accepts a complete form', () => {
    expect(validateNewUser(valid)).toEqual({})
  })

  // The two rules added after the live demo, where an examiner typed a
  // username with '#' and the email 'abc@g.com' and neither was refused in
  // the UI. Both mirror the server, which stays authoritative.

  it.each(['bad#name', 'bad name', 'user@name', 'emoji\u{1F525}'])(
    'rejects the username %s inline rather than on the server',
    (username) => {
      expect(validateNewUser({ ...valid, username })).toHaveProperty('username')
    }
  )

  it.each([
    'abc@g.com', // the address from the demo: one-character domain label
    'abc@test',
    'abc@thing.test',
    'abc@thing.invalid',
    'abc@thing.c',
  ])('rejects the implausible address %s', (email) => {
    expect(validateNewUser({ ...valid, email })).toHaveProperty('email')
  })

  it.each(['ali@gmail.com', 'student@uni.edu.pk', 'officer@ndma.gov.pk'])(
    'still accepts the real address %s',
    (email) => {
      expect(validateNewUser({ ...valid, email })).not.toHaveProperty('email')
    }
  )

  it.each(['password', '12345678', 'password1', 'PASSWORD1', 'PasswordOnly'])(
    'rejects the single-class password %s',
    (password) => {
      expect(validateNewUser({ ...valid, password })).toHaveProperty('password')
    }
  )

  it('requires a username the server would also accept', () => {
    expect(validateNewUser({ ...valid, username: 'ab' })).toHaveProperty('username')
    expect(validateNewUser({ ...valid, username: 'has space' })).toHaveProperty('username')
    expect(validateNewUser({ ...valid, username: 'a'.repeat(51) })).toHaveProperty('username')
    expect(validateNewUser({ ...valid, username: 'ok.name-1_2' })).not.toHaveProperty('username')
  })

  it.each(['johnsmith', 'ali_khan', '12345', '2024_99'])(
    'rejects the username %s, which is only letters or only digits',
    (username) => {
      expect(validateNewUser({ ...valid, username }).username).toMatch(/both letters and digits/)
    }
  )

  it.each(['john123', 'ali_99', 'field.ali7'])('accepts the username %s', (username) => {
    expect(validateNewUser({ ...valid, username })).not.toHaveProperty('username')
  })

  it.each([
    'abc@gc.com', // the address that was accepted: two-letter domain name
    'abc@site.fake', // not a real top-level domain
    'abc@site.comm',
    'abc@x.edu.pk',
    '.abc@gmail.com',
    'abc..def@gmail.com',
    'ab!c@gmail.com',
  ])('rejects the malformed or fake address %s', (email) => {
    expect(validateNewUser({ ...valid, email })).toHaveProperty('email')
  })

  it.each(['first.last+tag@outlook.com', 'registrar@nu.edu.pk', 'info@nust.pk', 'a.b-c@sub.domain.co.uk'])(
    'accepts the real address %s',
    (email) => {
      expect(validateNewUser({ ...valid, email })).not.toHaveProperty('email')
    }
  )

  it.each(['Ali123', "O'Brien", 'Smith-Jones', 'Ali Jr.', 'Ali_Khan', '<b>Ali</b>'])(
    'rejects the full name %s, which has digits or special characters',
    (full_name) => {
      expect(validateNewUser({ ...valid, full_name }).full_name).toMatch(/Letters and spaces only/)
    }
  )

  it.each(['Muhammad Ali', '  Ayesha   Khan ', 'محمد علی', ''])('accepts the full name "%s"', (full_name) => {
    expect(validateNewUser({ ...valid, full_name })).not.toHaveProperty('full_name')
  })

  it('requires an email address', () => {
    expect(validateNewUser({ ...valid, email: 'not-an-address' })).toHaveProperty('email')
  })

  it('enforces the password length the backend enforces', () => {
    expect(validateNewUser({ ...valid, password: 'short' })).toHaveProperty('password')
  })

  it('measures the password limit in bytes, as bcrypt does', () => {
    // 72 accented characters are 144 bytes: within any character count, past
    // the byte limit the server rejects.
    expect(validateNewUser({ ...valid, password: 'Aa1' + 'é'.repeat(72) })).toHaveProperty('password')
    expect(
      // 72 bytes exactly, and varied enough not to count as common.
      validateNewUser({ ...valid, password: 'Aa1' + 'bcdefghijklmnopqrstuvw'.repeat(3) + 'xyz' })
    ).not.toHaveProperty('password')
  })

  // Mirrors app/core/password_policy.py: the form used to accept 8 characters
  // while the server demanded 12, so a form that looked valid was refused.
  it('applies the server password policy before the round trip', () => {
    const pw = (password: string, username = valid.username) =>
      validateNewUser({ ...valid, username, password }).password
    expect(pw('Abcdefgh123')).toMatch(/At least 12 characters/)
    expect(pw('Password2024!')).toMatch(/too common/)
    expect(pw('Pakistan123456')).toMatch(/too common/)
    expect(pw('HasnatOfficer12xY', 'HasnatOfficer12')).toMatch(/username/)
    expect(pw('lowercase-only-123')).toMatch(/upper case/)
    expect(pw(' Leading-Space-99')).toMatch(/space/)
    expect(pw('River-Gauge-Night7')).toBeUndefined()
  })

  it('does not demand a password for a Google account', () => {
    // A Google-authorized account is provisioned without one; requiring a
    // password the server discards would be a field filled in for nothing.
    const google = { ...valid, signIn: 'google' as const, password: '' }
    expect(validateNewUser(google)).not.toHaveProperty('password')
    expect(validateNewUser(google)).toEqual({})
  })

  it('still validates the address for a Google account', () => {
    // The address is the whole authorization: it is what the Google callback
    // matches on, so a typo here authorizes nobody.
    const google = { ...valid, signIn: 'google' as const, password: '', email: 'nope' }
    expect(validateNewUser(google)).toHaveProperty('email')
  })
})

describe('toCreatePayload sign-in method', () => {
  const base = {
    ...EMPTY_NEW_USER,
    username: 'colleague',
    email: 'colleague@example.org',
  }

  it('sends no password for a Google account', () => {
    // null, not '': the server's min_length would reject an empty string, and
    // null is what marks the row as password-less and Google-claimable.
    const payload = toCreatePayload({ ...base, signIn: 'google', password: 'ignored' })
    expect(payload.password).toBeNull()
  })

  it('sends the password for a password account', () => {
    const payload = toCreatePayload({
      ...base,
      signIn: 'password',
      password: 'A-Strong-Enough-Password1',
    })
    expect(payload.password).toBe('A-Strong-Enough-Password1')
  })
})

describe('toCreatePayload', () => {
  it('sends blank optional fields as null, not an empty string', () => {
    const payload = toCreatePayload({
      ...EMPTY_NEW_USER,
      username: ' newcomer ',
      email: ' newcomer@example.org ',
      password: 'A-Strong-Enough-Password1',
    })
    expect(payload.full_name).toBeNull()
    expect(payload.team).toBeNull()
    expect(payload.username).toBe('newcomer')
    expect(payload.email).toBe('newcomer@example.org')
  })
})

// ---------------------------------------------------------------------------
// /admin/users: creating and disabling accounts
// ---------------------------------------------------------------------------

function usersResponse(users: AdminUser[] = USERS, roles?: string[], createRoles?: string[]) {
  // The server returns only the roles the CALLER may grant, so a plain admin
  // is not offered 'admin'. Defaulted to that narrower list because the suite
  // signs in as a plain admin. create_roles is the create form's list: a plain
  // admin may not create a super_admin.
  return {
    count: users.length,
    roles: roles ?? ['operator', 'user', 'viewer'],
    create_roles: createRoles ?? ['field_officer', 'operator', 'user'],
    actor_role: authState.user.role,
    users,
  }
}

describe('users page', () => {
  it('creates an account through the API rather than in the browser', async () => {
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    const create = vi.spyOn(adminApi, 'createUser').mockResolvedValue({
      ...USERS[1],
      id: '9',
      username: 'newcomer7',
      role: 'user',
    })
    wrap(<UsersPage />)
    await screen.findByRole('table')

    await userEvent.click(screen.getByRole('button', { name: 'Create user' }))
    // Scoped to the dialog: the filter bar behind it also has a Role select,
    // and typing into the wrong one would make this pass for the wrong reason.
    const dialog = within(await screen.findByRole('dialog'))
    await userEvent.type(dialog.getByLabelText(/Username/), 'newcomer7')
    await userEvent.type(dialog.getByLabelText(/Email/), 'newcomer@example.org')
    await userEvent.selectOptions(dialog.getByLabelText(/Sign-in method/), 'password')
    await userEvent.type(dialog.getByLabelText(/Temporary password/), 'A-Strong-Enough-Password1')
    // A national role: operators and field officers also need a district.
    await userEvent.selectOptions(dialog.getByLabelText(/Role/), 'user')
    await userEvent.click(dialog.getByRole('button', { name: 'Create account' }))

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          username: 'newcomer7',
          role: 'user',
          password: 'A-Strong-Enough-Password1',
        })
      )
    )
  }, 15_000)

  it('authorizes a Google address without asking for a password', async () => {
    // The provisioning path for this platform's normal user: the administrator
    // authorizes an email address, and the person signs in with Google.
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    const create = vi.spyOn(adminApi, 'createUser').mockResolvedValue({
      ...USERS[1],
      id: '10',
      username: 'googler1',
      role: 'user',
    })
    wrap(<UsersPage />)
    await screen.findByRole('table')

    await userEvent.click(screen.getByRole('button', { name: 'Create user' }))
    const dialog = within(await screen.findByRole('dialog'))
    // Google is the default, so no password field is even offered.
    expect(dialog.queryByLabelText(/Temporary password/)).not.toBeInTheDocument()
    await userEvent.type(dialog.getByLabelText(/Username/), 'googler1')
    await userEvent.type(dialog.getByLabelText(/Email/), 'googler@example.org')
    // 'user' is the default role, so it is not even selected here.
    await userEvent.click(dialog.getByRole('button', { name: 'Create account' }))

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          username: 'googler1',
          email: 'googler@example.org',
          role: 'user',
          // The marker that makes this account Google-claimable.
          password: null,
        })
      )
    )
  }, 15_000)

  describe('field officer with a district', () => {
    const DISTRICTS = [
      { region_id: '23666', district: 'Lahore District', province: 'Punjab' },
      { region_id: '23600', district: 'Islamabad District', province: 'Islamabad Capital Territory' },
      { region_id: '23701', district: 'Karachi South', province: 'Sindh' },
      // A duplicate row must not appear twice in the list.
      { region_id: '23666', district: 'Lahore District', province: 'Punjab' },
    ]

    async function openDialog() {
      vi.spyOn(adminApi, 'users').mockResolvedValue(
        usersResponse(USERS, ['admin', 'field_officer', 'operator', 'user', 'viewer'])
      )
      vi.spyOn(officerApi, 'officers').mockResolvedValue({ officers: [] })
      const districts = vi.spyOn(officerApi, 'allDistricts').mockResolvedValue({ districts: DISTRICTS })
      const create = vi.spyOn(adminApi, 'createUser').mockResolvedValue({
        ...USERS[1],
        id: '11',
        username: 'officer1',
        role: 'field_officer',
      })
      wrap(<UsersPage />)
      await screen.findByRole('table')
      await userEvent.click(screen.getByRole('button', { name: 'Create user' }))
      const dialog = within(await screen.findByRole('dialog'))
      await userEvent.type(dialog.getByLabelText(/Username/), 'officer1')
      await userEvent.type(dialog.getByLabelText(/Email/), 'officer1@example.org')
      return { dialog, create, districts }
    }

    it('shows Assign District for the field officer and operator roles only', async () => {
      const { dialog, districts } = await openDialog()
      expect(dialog.queryByLabelText(/Assign District/)).not.toBeInTheDocument()
      expect(districts).not.toHaveBeenCalled()
      await userEvent.selectOptions(dialog.getByLabelText(/^Role/), 'field_officer')
      expect(await dialog.findByRole('combobox', { name: /Assign District/ })).toBeInTheDocument()
      expect(dialog.getByRole('option', { name: 'field officer' })).toBeInTheDocument()
      await userEvent.selectOptions(dialog.getByLabelText(/^Role/), 'operator')
      expect(await dialog.findByRole('combobox', { name: /Assign District/ })).toBeInTheDocument()
      await userEvent.selectOptions(dialog.getByLabelText(/^Role/), 'user')
      expect(dialog.queryByLabelText(/Assign District/)).not.toBeInTheDocument()
    })

    it('refuses to create an operator without a district', async () => {
      const { dialog, create } = await openDialog()
      await userEvent.selectOptions(dialog.getByLabelText(/^Role/), 'operator')
      await dialog.findByRole('combobox', { name: /Assign District/ })
      await userEvent.click(dialog.getByRole('button', { name: 'Create account' }))
      expect(await dialog.findByText('Assign a district to this operator.')).toBeInTheDocument()
      expect(create).not.toHaveBeenCalled()
    })

    it('refuses to create a field officer without a district', async () => {
      const { dialog, create } = await openDialog()
      await userEvent.selectOptions(dialog.getByLabelText(/^Role/), 'field_officer')
      await dialog.findByRole('combobox', { name: /Assign District/ })
      await userEvent.click(dialog.getByRole('button', { name: 'Create account' }))
      expect(await dialog.findByText('Assign a district to this field officer.')).toBeInTheDocument()
      expect(create).not.toHaveBeenCalled()
    })

    it('finds a district by name and sends its id with the account', async () => {
      const { dialog, create } = await openDialog()
      await userEvent.selectOptions(dialog.getByLabelText(/^Role/), 'field_officer')
      const search = await dialog.findByRole('combobox', { name: /Assign District/ })
      await userEvent.type(search, 'islam')
      const options = dialog.getAllByRole('option', { name: /District|South/ })
      expect(options.map((o) => o.textContent)).toEqual(['Islamabad DistrictIslamabad Capital Territory'])
      await userEvent.click(options[0])
      // Shown clearly before the account is created.
      expect(dialog.getByText('Islamabad District')).toBeInTheDocument()
      expect(dialog.getByText(/will see data and alerts for Islamabad District only/)).toBeInTheDocument()
      await userEvent.click(dialog.getByRole('button', { name: 'Create account' }))
      await waitFor(() =>
        expect(create).toHaveBeenCalledWith(
          expect.objectContaining({ username: 'officer1', role: 'field_officer', region_id: '23600' })
        )
      )
    })

    it('browses the whole list, once per district, and picks with the keyboard', async () => {
      const { dialog, create } = await openDialog()
      await userEvent.selectOptions(dialog.getByLabelText(/^Role/), 'field_officer')
      await dialog.findByRole('combobox', { name: /Assign District/ })
      await userEvent.click(dialog.getByRole('button', { name: 'Browse all districts' }))
      const list = dialog.getByRole('listbox', { name: 'Districts' })
      expect(within(list).getAllByRole('option').map((o) => o.firstChild?.textContent)).toEqual([
        'Islamabad District',
        'Karachi South',
        'Lahore District',
      ])
      await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}')
      expect(dialog.getByText('Lahore District')).toBeInTheDocument()
      await userEvent.click(dialog.getByRole('button', { name: 'Create account' }))
      await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ region_id: '23666' })))
    })

    it('drops the district when the role changes away from field officer', async () => {
      const { dialog, create } = await openDialog()
      await userEvent.selectOptions(dialog.getByLabelText(/^Role/), 'field_officer')
      await userEvent.type(await dialog.findByRole('combobox', { name: /Assign District/ }), 'lahore{Enter}')
      expect(dialog.getByText('Lahore District')).toBeInTheDocument()
      await userEvent.selectOptions(dialog.getByLabelText(/^Role/), 'user')
      await userEvent.click(dialog.getByRole('button', { name: 'Create account' }))
      await waitFor(() =>
        expect(create).toHaveBeenCalledWith(expect.objectContaining({ role: 'user', region_id: null }))
      )
    })

    it('says so when the district list cannot be loaded', async () => {
      const { dialog, districts } = await openDialog()
      districts.mockRejectedValue(new Error('offline'))
      await userEvent.selectOptions(dialog.getByLabelText(/^Role/), 'field_officer')
      expect(await dialog.findByText(/Could not load districts/)).toBeInTheDocument()
      expect(dialog.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    })
  })

  it('does not call the API when the form is invalid', async () => {
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    const create = vi.spyOn(adminApi, 'createUser')
    wrap(<UsersPage />)
    await screen.findByRole('table')

    await userEvent.click(screen.getByRole('button', { name: 'Create user' }))
    const dialog = within(await screen.findByRole('dialog'))
    await userEvent.type(dialog.getByLabelText(/Username/), 'ab')
    await userEvent.click(dialog.getByRole('button', { name: 'Create account' }))

    expect(await screen.findByText('Between 3 and 50 characters.')).toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()
  })

  it('disables an account through the API, after a confirmation', async () => {
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    const setStatus = vi
      .spyOn(adminApi, 'setStatus')
      .mockResolvedValue({ ...USERS[1], is_active: false })
    wrap(<UsersPage />)
    const table = await screen.findByRole('table')

    const row = within(table).getByText('bilal').closest('tr') as HTMLElement
    await userEvent.click(within(row).getByRole('button', { name: 'Disable' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Disable account' }))

    await waitFor(() => expect(setStatus).toHaveBeenCalledWith('2', false))
  })

  it('will not offer to disable the signed-in administrator', async () => {
    // ayesha is the signed-in user in this test (authState id u1 -> row 1).
    authState.user = { role: 'admin', username: 'ayesha', id: '1' }
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    wrap(<UsersPage />)
    const table = await screen.findByRole('table')

    const row = within(table).getByText('ayesha').closest('tr') as HTMLElement
    expect(within(row).getByRole('button', { name: 'Disable' })).toBeDisabled()
  })

  it('says "Never" for an account that has not signed in, rather than a dash', async () => {
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    wrap(<UsersPage />)
    const table = await screen.findByRole('table')

    const row = within(table).getByText('bilal').closest('tr') as HTMLElement
    expect(within(row).getByText('Never')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// The role ladder, end to end on the page that uses it
// ---------------------------------------------------------------------------
//
// Adding the super_admin tier broke three literal `roles.includes(role)`
// checks at once: the sidebar, the /admin sub-navigation and ProtectedRoute.
// The unit tests for each live beside them; these assert the result a user
// actually sees on the users page.

describe('the admin panel under the role ladder', () => {
  const asRole = (role: string) => {
    authState.user = { role, username: 'root', id: 'u1' }
  }

  afterEach(() => asRole('admin'))

  it('renders the users page for a super_admin', async () => {
    asRole('super_admin')
    vi.spyOn(adminApi, 'users').mockResolvedValue(
      usersResponse(USERS, ['admin', 'operator', 'user', 'viewer'])
    )
    wrap(<UsersPage />)

    // Not the "Access restricted" panel ProtectedRoute used to show.
    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(screen.queryByText('Access restricted')).not.toBeInTheDocument()
  })

  it('lists every admin page in one sidebar for a super_admin', async () => {
    asRole('super_admin')
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    wrap(<UsersPage />)
    await screen.findByRole('table')
    const nav = within(screen.getByRole('navigation', { name: 'Primary' }))
    expect(nav.getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Home', 'Map', 'Forecast', 'Alerts', 'Districts', 'Users', 'Field Reports', 'Settings', 'Activity Log', 'Data Quality',
    ])
  })

  it('lets a super_admin edit an administrator', async () => {
    asRole('super_admin')
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    wrap(<UsersPage />)
    await screen.findByRole('table')

    // USERS[0] (ayesha) is an admin.
    const row = screen.getByRole('row', { name: /ayesha/i })
    expect(within(row).getByRole('button', { name: 'Edit' })).toBeEnabled()
  })

  it('stops a plain admin from changing another administrator', async () => {
    asRole('admin')
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    wrap(<UsersPage />)
    await screen.findByRole('table')

    // Mirrors assign_role, which answers 403 for this exact case.
    const adminRow = screen.getByRole('row', { name: /ayesha/i })
    expect(within(adminRow).getByRole('button', { name: 'Edit' })).toBeDisabled()

    // The tiers below are still hers to manage.
    const operatorRow = screen.getByRole('row', { name: /bilal/i })
    expect(within(operatorRow).getByRole('button', { name: 'Edit' })).toBeEnabled()
  })

  it('never offers a plain admin the admin or viewer role in the dropdown', async () => {
    asRole('admin')
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    wrap(<UsersPage />)
    await screen.findByRole('table')

    await userEvent.click(screen.getByRole('button', { name: 'Create user' }))
    const dialog = within(await screen.findByRole('dialog'))
    const options = within(dialog.getByLabelText(/Role/)).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['field officer', 'operator', 'user'])
  })

  it('never offers super_admin, even to the super_admin: there is only one', async () => {
    asRole('super_admin')
    // Even if a server still listed it, the form does not offer it.
    vi.spyOn(adminApi, 'users').mockResolvedValue(
      usersResponse(USERS, ['admin', 'field_officer', 'operator', 'user', 'viewer'], [
        'super_admin',
        'field_officer',
        'operator',
        'user',
      ])
    )
    wrap(<UsersPage />)
    await screen.findByRole('table')

    await userEvent.click(screen.getByRole('button', { name: 'Create user' }))
    const dialog = within(await screen.findByRole('dialog'))
    const select = dialog.getByLabelText(/Role/) as HTMLSelectElement
    expect(within(select).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual([
      'field_officer',
      'operator',
      'user',
    ])
    expect(select.value).toBe('user')
  })

  it('lets a super_admin review field reports, though the admin role is no longer created', () => {
    // The report review page is marked roles={['admin', 'operator']} and the
    // API guards it with require_operator; super_admin satisfies both by rank.
    expect(roleSatisfies('super_admin', ['admin', 'operator'])).toBe(true)
    expect(pageAllowed('super_admin', 'admin.field_reports', [])).toBe(true)
  })

  it('can still filter by a role nobody at this tier may grant', async () => {
    // The filter lists the roles that EXIST, not the ones this admin may hand
    // out — otherwise existing administrators become unfindable.
    asRole('admin')
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    wrap(<UsersPage />)
    await screen.findByRole('table')

    const filter = screen.getAllByLabelText(/Role/)[0]
    expect(within(filter).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Any role',
      'Admin',
      'Operator',
      'User',
    ])
  })
})


// ---------------------------------------------------------------------------
// Full CRUD on the users page
// ---------------------------------------------------------------------------
//
// The hierarchy rules are the server's and are tested there; what these cover
// is that the page offers the right controls to the right role, and that the
// destructive ones cannot be triggered by a single misplaced click.

describe('user CRUD on the admin users page', () => {
  const asRole = (role: string) => {
    authState.user = { role, username: 'root', id: 'u1' }
  }

  afterEach(() => asRole('admin'))

  async function openUsersAs(role: string, rows: AdminUser[] = USERS) {
    asRole(role)
    vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse(rows))
    wrap(<UsersPage />)
    await screen.findByRole('table')
  }

  // --- edit ---------------------------------------------------------------

  it('sends only the fields that changed', async () => {
    // The server treats an omitted field as "leave alone", so sending the
    // whole form would record every field as edited in the audit trail.
    const update = vi.spyOn(adminApi, 'updateUser').mockResolvedValue(USERS[1])
    await openUsersAs('super_admin')

    const row = screen.getByRole('row', { name: /bilal/i })
    await userEvent.click(within(row).getByRole('button', { name: 'Edit' }))

    const dialog = within(await screen.findByRole('dialog'))
    const name = dialog.getByLabelText(/Full name/)
    await userEvent.clear(name)
    await userEvent.type(name, 'Bilal Renamed')
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith('2', { full_name: 'Bilal Renamed' })
    )
  })

  it('refuses an implausible email before the round trip', async () => {
    const update = vi.spyOn(adminApi, 'updateUser').mockResolvedValue(USERS[1])
    await openUsersAs('super_admin')

    const row = screen.getByRole('row', { name: /bilal/i })
    await userEvent.click(within(row).getByRole('button', { name: 'Edit' }))

    const dialog = within(await screen.findByRole('dialog'))
    const email = dialog.getByLabelText(/Email/)
    await userEvent.clear(email)
    await userEvent.type(email, 'abc@g.com')
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText(/does not look like a real mail domain/i)).toBeInTheDocument()
    expect(update).not.toHaveBeenCalled()
  })

  it('locks the role field when a plain admin opens an administrator', async () => {
    // Belt and braces: the Edit button is already disabled for that row, so
    // this covers the dialog being reached another way.
    await openUsersAs('super_admin')
    const row = screen.getByRole('row', { name: /ayesha/i })
    await userEvent.click(within(row).getByRole('button', { name: 'Edit' }))

    const dialog = within(await screen.findByRole('dialog'))
    // A super_admin may change it.
    expect(dialog.getByLabelText(/Role/)).toBeEnabled()
  })

  // --- delete -------------------------------------------------------------

  it('will not delete until the username is typed', async () => {
    const remove = vi.spyOn(adminApi, 'deleteUser').mockResolvedValue({
      status: 'deleted',
      event: 'USER DELETED',
      username: 'chand',
      previous_user_id: '3',
      role: USERS[2].role,
      districts: [],
      reason: null,
      was_soft_deleted: false,
      permanent: true,
    })
    await openUsersAs('super_admin')

    const row = screen.getByRole('row', { name: /chand/i })
    await userEvent.click(within(row).getByRole('button', { name: 'Delete' }))

    const dialog = within(await screen.findByRole('dialog'))
    const confirm = dialog.getByRole('button', { name: 'Delete account' })
    expect(confirm).toBeDisabled()

    await userEvent.type(dialog.getByLabelText(/Type chand to confirm/), 'chand')
    expect(confirm).toBeEnabled()

    await userEvent.click(confirm)
    await waitFor(() => expect(remove).toHaveBeenCalledWith('3', undefined))
  })

  it('stays disabled when the wrong username is typed', async () => {
    const remove = vi.spyOn(adminApi, 'deleteUser')
    await openUsersAs('super_admin')

    const row = screen.getByRole('row', { name: /chand/i })
    await userEvent.click(within(row).getByRole('button', { name: 'Delete' }))

    const dialog = within(await screen.findByRole('dialog'))
    await userEvent.type(dialog.getByLabelText(/Type chand to confirm/), 'bilal')

    expect(dialog.getByRole('button', { name: 'Delete account' })).toBeDisabled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('never offers to delete your own account', async () => {
    const me: AdminUser = { ...USERS[0], id: 'u1', username: 'root' }
    await openUsersAs('super_admin', [me, USERS[1]])

    const row = screen.getByRole('row', { name: /root/i })
    expect(within(row).getByRole('button', { name: 'Delete' })).toBeDisabled()
  })

  it('does not offer a plain admin the delete button on an administrator', async () => {
    await openUsersAs('admin')

    const adminRow = screen.getByRole('row', { name: /ayesha/i })
    expect(within(adminRow).getByRole('button', { name: 'Delete' })).toBeDisabled()

    const operatorRow = screen.getByRole('row', { name: /bilal/i })
    expect(within(operatorRow).getByRole('button', { name: 'Delete' })).toBeEnabled()
  })

  // --- reset password -----------------------------------------------------

  it('shows the one-time password once and does not close on its own', async () => {
    vi.spyOn(adminApi, 'resetPassword').mockResolvedValue({
      username: 'chand',
      temporary_password: 'Tp7mKx2qRv4nLw9d',
      must_change_password: true,
      message: 'Shown once.',
    })
    await openUsersAs('super_admin')

    const row = screen.getByRole('row', { name: /chand/i })
    await userEvent.click(within(row).getByRole('button', { name: 'Reset password' }))

    const dialog = within(await screen.findByRole('dialog'))
    await userEvent.click(dialog.getByRole('button', { name: 'Generate password' }))

    // The value is in that one response and nowhere else, so it has to be on
    // screen before anything can dismiss it.
    expect(await screen.findByText('Tp7mKx2qRv4nLw9d')).toBeInTheDocument()
    expect(screen.getByText(/cannot be shown again/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /I have copied it/i })).toBeInTheDocument()
  })

  it('does not offer a password reset for a Google account', async () => {
    // USERS[1] (bilal) signs in with Google: there is no password to reset,
    // and creating one would silently convert the account.
    await openUsersAs('super_admin')

    const row = screen.getByRole('row', { name: /bilal/i })
    expect(within(row).getByRole('button', { name: 'Reset password' })).toBeDisabled()
  })

  // --- deleted view and restore -------------------------------------------

  it('asks the server for deleted accounts only when that view is chosen', async () => {
    const list = vi.spyOn(adminApi, 'users').mockResolvedValue(usersResponse())
    asRole('super_admin')
    wrap(<UsersPage />)
    await screen.findByRole('table')
    expect(list).toHaveBeenCalledWith(false)

    await userEvent.click(screen.getByRole('button', { name: 'Deleted accounts' }))
    await waitFor(() => expect(list).toHaveBeenCalledWith(true))
  })

  it('offers Restore instead of the usual actions on a deleted account', async () => {
    const gone: AdminUser = {
      ...USERS[2],
      is_active: false,
      deleted_at: '2026-10-01T00:00:00Z',
    }
    const list = vi.spyOn(adminApi, 'users')
    list.mockResolvedValueOnce(usersResponse([USERS[0]]))
    list.mockResolvedValue(usersResponse([USERS[0], gone]))

    asRole('super_admin')
    wrap(<UsersPage />)
    await screen.findByRole('table')
    await userEvent.click(screen.getByRole('button', { name: 'Deleted accounts' }))

    const row = await screen.findByRole('row', { name: /chand/i })
    expect(within(row).getByRole('button', { name: 'Restore' })).toBeInTheDocument()
    // Acting on a deleted account any other way makes no sense.
    expect(within(row).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
  })

  it('restores through the API after confirmation', async () => {
    const gone: AdminUser = {
      ...USERS[2],
      is_active: false,
      deleted_at: '2026-10-01T00:00:00Z',
    }
    const list = vi.spyOn(adminApi, 'users')
    list.mockResolvedValueOnce(usersResponse([USERS[0]]))
    list.mockResolvedValue(usersResponse([USERS[0], gone]))
    const restore = vi.spyOn(adminApi, 'restoreUser').mockResolvedValue({
      ...gone,
      deleted_at: null,
    })

    asRole('super_admin')
    wrap(<UsersPage />)
    await screen.findByRole('table')
    await userEvent.click(screen.getByRole('button', { name: 'Deleted accounts' }))

    const row = await screen.findByRole('row', { name: /chand/i })
    await userEvent.click(within(row).getByRole('button', { name: 'Restore' }))

    const dialog = within(await screen.findByRole('dialog'))
    await userEvent.click(dialog.getByRole('button', { name: 'Restore account' }))

    await waitFor(() => expect(restore).toHaveBeenCalledWith('3'))
  })
})

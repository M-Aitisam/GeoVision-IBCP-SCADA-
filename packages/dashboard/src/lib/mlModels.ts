// packages/dashboard/src/lib/mlModels.ts
//
// One comparable view per model for the ML pages: the deployed CatBoost and
// the candidates the latest training run produced. Everything is copied from
// the API response; this module only arranges it. No metric is computed here.
import type { ClassMetrics, MlOverview, ModelVersionRow } from '@/services/api/mlAdminApi'

export type ModelKey = 'deployed' | 'catboost' | 'xgboost'

export interface ModelView {
  key: ModelKey
  label: string
  role: 'deployed' | 'candidate'
  /** The decision rule its forecasts use: deployed = served rule, candidates = argmax. */
  rule: 'served' | 'argmax'
  version: string | null
  /** Train / validation / test on the CURRENT 75/10/15 split. */
  current: { training?: ClassMetrics; validation?: ClassMetrics; test?: ClassMetrics; testOther?: ClassMetrics }
  /** One-line note on what "training" means for this model. */
  dataNote: string
  forecasts: number | null
}

const pickVersion = (versions: ModelVersionRow[], prefix: string) =>
  versions.find((v) => v.model_version.startsWith(prefix))?.model_version ?? null

/**
 * Views in display order: deployed first, then candidates as the training run
 * listed them. A candidate's metrics are its own report's; the deployed model's
 * are its scores on the same rows, from the same metric code.
 */
export function modelViews(o: MlOverview): ModelView[] {
  const report = o.training_report
  const views: ModelView[] = []
  const deployed = report?.deployed_on_same_split
  if (o.deployed.status === 'TRAINED') {
    views.push({
      key: 'deployed',
      label: `${o.deployed.model ?? 'CatBoost'} (deployed)`,
      role: 'deployed',
      rule: 'served',
      version: o.deployed.model_version ?? null,
      current: deployed
        ? {
            training: deployed.splits.training?.served,
            validation: deployed.splits.validation?.served,
            test: deployed.splits.test?.served,
            testOther: deployed.splits.test?.argmax,
          }
        : {},
      dataNote: 'Trained on 2016–2022 history; scored here on the current split (none of it was its training data).',
      forecasts: o.deployed.model_version ? o.predictions_by_version[o.deployed.model_version]?.forecasts ?? 0 : null,
    })
  }
  for (const m of report?.models ?? []) {
    const key = (m.key === 'xgboost' ? 'xgboost' : 'catboost') as ModelKey
    const version = pickVersion(o.versions, key === 'xgboost' ? 'drought-xgboost-db24' : 'drought-catboost-db24')
    views.push({
      key,
      label: `${m.label} (new)`,
      role: 'candidate',
      rule: 'argmax',
      version,
      current: {
        training: m.splits.training,
        validation: m.splits.validation,
        test: m.splits.test_uncalibrated,
        testOther: m.splits.test,
      },
      dataNote: 'Trained on the 75% training slice of 2024–2026 observations.',
      forecasts: version ? o.predictions_by_version[version]?.forecasts ?? 0 : null,
    })
  }
  return views
}

/** The view with the best test F1 macro, or null when none has one. */
export function bestOnTest(views: ModelView[]): ModelView | null {
  const scored = views.filter((v) => typeof v.current.test?.f1_macro === 'number')
  if (scored.length === 0) return null
  return scored.reduce((a, b) => ((b.current.test!.f1_macro as number) > (a.current.test!.f1_macro as number) ? b : a))
}

/** Shares of the split, as whole-number percentages that still sum to 100. */
export function splitPercents(shares: number[]): number[] {
  const raw = shares.map((s) => s * 100)
  const floors = raw.map(Math.floor)
  let remainder = 100 - floors.reduce((a, b) => a + b, 0)
  const order = raw.map((r, i) => [r - floors[i], i] as const).sort((a, b) => b[0] - a[0])
  for (const [, i] of order) {
    if (remainder <= 0) break
    floors[i] += 1
    remainder -= 1
  }
  return floors
}

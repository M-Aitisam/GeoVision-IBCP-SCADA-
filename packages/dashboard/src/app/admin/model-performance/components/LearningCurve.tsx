// packages/dashboard/src/app/admin/model-performance/components/LearningCurve.tsx
'use client'

// Training vs validation loss per boosting iteration, from the pipeline's own
// recorded learning curve. Two series: blue training, amber dashed validation
// (palette validated for CVD and contrast in light and dark; the dash is the
// secondary encoding). One y-axis; a legend and a table alternative.
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

const TRAIN = '#0284c7'
const VALID = '#d97706'

export default function LearningCurve({
  training,
  validation,
  step,
  bestIteration,
  metric,
}: {
  training: number[]
  validation: number[]
  step: number
  bestIteration?: number | null
  metric: string
}) {
  const n = Math.max(training.length, validation.length)
  const data = Array.from({ length: n }, (_, i) => ({
    iteration: i * step,
    training: training[i] ?? null,
    validation: validation[i] ?? null,
  }))
  return (
    <figure>
      <div className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 16, bottom: 4, left: 0 }}>
            <CartesianGrid stroke="hsl(var(--gv-border))" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="iteration" tick={{ fontSize: 11 }} minTickGap={28} label={{ value: 'Iteration', position: 'insideBottom', offset: -2, fontSize: 11 }} />
            <YAxis tick={{ fontSize: 11 }} width={48} domain={['auto', 'auto']} tickFormatter={(v: number) => v.toFixed(2)} />
            <Tooltip
              formatter={(value, name) => [Number(value).toFixed(4), name === 'training' ? 'Training loss' : 'Validation loss']}
              labelFormatter={(it) => `Iteration ${it}`}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} formatter={(v) => (v === 'training' ? 'Training (class-weighted)' : 'Validation')} />
            {bestIteration != null && (
              <ReferenceLine x={Math.round(bestIteration / step) * step} stroke="hsl(var(--gv-border))" label={{ value: 'kept', fontSize: 10, position: 'top' }} />
            )}
            <Line type="monotone" dataKey="training" stroke={TRAIN} strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="validation" stroke={VALID} strokeWidth={2} strokeDasharray="5 3" dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="mt-1 text-micro text-content-subtle">{metric}</figcaption>
    </figure>
  )
}

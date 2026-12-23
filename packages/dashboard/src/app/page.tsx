// packages/dashboard/src/app/page.tsx
'use client'

// The public landing page.
//
// A 3D globe opens the page; everything under it is plain, readable product
// description. The honesty rules from the rest of the system apply here too:
// a signed-out visitor has no session, so there are no live readings on this
// page. Every number is either a documented fact of the deployment (district
// count, boundary area, data sources, history start) or the district list
// itself, exported from the database. Each capability carries its real
// status, including the ones still being validated.
import Link from 'next/link'
import {
  ArrowRight,
  Bell,
  BrainCircuit,
  CloudRain,
  Cpu,
  Database,
  Droplets,
  Gauge,
  Globe2,
  Layers,
  Map as MapIcon,
  Radio,
  Satellite,
  ShieldCheck,
  Sprout,
  Sun,
  Waves,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import AnomalySignal from '@/components/landing/AnomalySignal'
import GlobeHero from '@/components/landing/GlobeHero'
import LandingNav from '@/components/landing/LandingNav'
import PortalCards from '@/components/auth/PortalCards'
import RevisitTimeline from '@/components/landing/RevisitTimeline'
import { DISTRICTS, TOTAL_AREA_KM2, provinceCounts } from '@/components/landing/districts'
import Reveal from '@/components/motion/Reveal'
import { useAuth } from '@/context/AuthContext'
import { cn } from '@/lib/cn'
import { homeFor } from '@/lib/roles'

const SOURCES = [
  { id: 'COPERNICUS/S2_SR_HARMONIZED', name: 'Sentinel-2 MSI', band: 'Optical · 13 bands', resolution: '10 m', reads: 'Surface reflectance, NDVI, vegetation condition', icon: Sprout, tone: 'text-domain-agriculture' },
  { id: 'COPERNICUS/S1_GRD', name: 'Sentinel-1 SAR', band: 'C-band radar · VV/VH', resolution: '10 m', reads: 'Backscatter and open water, through cloud', icon: Droplets, tone: 'text-accent' },
  { id: 'UCSB-CHG/CHIRPS/DAILY', name: 'CHIRPS', band: 'Blended gauge · satellite', resolution: '5 km', reads: 'Daily rainfall and deficit against climatology', icon: CloudRain, tone: 'text-domain-water' },
  { id: 'MODIS/061/MOD13Q1', name: 'MODIS Vegetation', band: '16-day composite', resolution: '250 m', reads: 'NDVI and EVI, long-baseline vegetation trend', icon: Layers, tone: 'text-sev-watch' },
  { id: 'MODIS/061/MOD11A2', name: 'MODIS LST', band: 'Thermal · 8-day', resolution: '1 km', reads: 'Land surface temperature and heat stress', icon: Radio, tone: 'text-domain-disaster' },
]

type Status = 'operational' | 'evaluating' | 'validation' | 'config'
// Short, plain badges. The detail behind each one sits in the card's note.
const STATUS: Record<Status, { label: string; className: string }> = {
  operational: { label: 'Live', className: 'border-sev-ok/30 bg-sev-ok-soft text-sev-ok' },
  evaluating: { label: 'In testing', className: 'border-brand/30 bg-brand/10 text-brand' },
  validation: { label: 'Being checked in the field', className: 'border-sev-watch/30 bg-sev-watch-soft text-sev-watch' },
  config: { label: 'Live in the app', className: 'border-sev-ok/30 bg-sev-ok-soft text-sev-ok' },
}

// What the platform does today, in plain words, each with its honest status
// (see the module reports for Phases 1 and 2).
const FEATURES: { title: string; body: string; icon: LucideIcon; tone: string; status: Status; note?: string }[] = [
  {
    title: 'Drought Monitoring',
    body: 'Every week, each district gets a drought level based on rainfall, crop greenness and heat, compared with what is normal for that district at that time of year.',
    icon: Sun, tone: 'text-sev-watch', status: 'operational',
  },
  {
    title: 'AI Drought Forecasting',
    body: 'A forecast of each district’s drought level for the week ahead, updated every day and checked against what really happened.',
    icon: BrainCircuit, tone: 'text-brand', status: 'evaluating',
    note: 'Accuracy is still being improved, and the results are shown openly.',
  },
  {
    title: 'Flood Detection',
    body: 'Radar satellites see through cloud and show land that has newly gone under water. Fields that flood every season on purpose, like rice paddies, are not counted as floods.',
    icon: Waves, tone: 'text-domain-water', status: 'validation',
  },
  {
    title: 'Agricultural Stress Monitoring',
    body: 'Shows which districts’ crops are under stress from dry weather or heat, and what is causing it.',
    icon: Sprout, tone: 'text-domain-agriculture', status: 'operational',
  },
  {
    title: 'Combined District Risk',
    body: 'Drought, flood, heat and crop stress combined into one risk level per district, so the districts that need help most are at the top.',
    icon: Gauge, tone: 'text-domain-disaster', status: 'operational',
  },
  {
    title: 'Emergency and Risk Alerts',
    body: 'An alert is raised only when a problem lasts and the evidence is strong, and it goes to the officers of the affected district.',
    icon: Bell, tone: 'text-sev-high', status: 'config',
    note: 'Email and SMS alerts are coming next.',
  },
]

const WORKFLOW: { title: string; body: string; icon: LucideIcon }[] = [
  { title: 'Satellite Data Collection', body: 'Rainfall, crop greenness, temperature and radar images for every district, from public satellites.', icon: Satellite },
  { title: 'Data Processing', body: 'Each reading is checked and compared with what is normal for that district. Missing data is never guessed.', icon: Database },
  { title: 'AI Analysis', body: 'Models look for drought and flood signs, and their accuracy is measured against what really happened.', icon: Cpu },
  { title: 'Risk Assessment', body: 'Each district gets one clear risk level, with the reasons behind it.', icon: Gauge },
  { title: 'Interactive Maps and Alerts', body: 'Maps for the team, a simple dashboard for field officers, and alerts for the districts at risk.', icon: MapIcon },
]

const ABOUT: { title: string; body: string; icon: LucideIcon }[] = [
  { title: 'Satellite-based monitoring', body: 'Free public satellites that watch rainfall, crops, heat and water across Pakistan.', icon: Satellite },
  { title: 'Artificial intelligence', body: 'Models that warn of drought and spot floods, with their accuracy shown openly.', icon: BrainCircuit },
  { title: 'Geospatial intelligence', body: 'Every number is tied to a place on the map and a date.', icon: Globe2 },
  { title: 'District-level monitoring', body: 'All 119 districts, each compared with its own normal, not a national average.', icon: MapIcon },
  { title: 'Disaster preparedness', body: 'Early warnings, plus reports from officers on the ground to confirm them.', icon: ShieldCheck },
]

const PROVINCE_COLOUR: Record<string, string> = {
  Punjab: '#34d399',
  Sindh: '#38bdf8',
  Balochistan: '#fbbf24',
  'North-West Frontier': '#a78bfa',
  'Federally Administered Tribal Areas': '#f472b6',
  Islamabad: '#f8fafc',
}

function SectionLabel({ index, children, dark }: { index: string; children: string; dark?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <span className={cn('gv-index text-micro font-bold', dark ? 'text-[hsl(var(--gv-accent))]' : 'text-brand')}>{index}</span>
      <span className={cn('h-px w-8', dark ? 'bg-white/25' : 'bg-line-strong')} aria-hidden="true" />
      <span className={cn('text-micro font-semibold uppercase tracking-[0.22em]', dark ? 'text-white/50' : 'text-content-subtle')}>
        {children}
      </span>
    </div>
  )
}

/** The 119 district centroids, plotted to scale (equirectangular, cos-corrected). */
function DistrictMap() {
  const minLon = 60.5
  const maxLon = 77.8
  const minLat = 23.6
  const maxLat = 37.2
  const k = Math.cos(30 * (Math.PI / 180))
  const W = 520
  const H = Math.round((W * (maxLat - minLat)) / ((maxLon - minLon) * k))
  const x = (lon: number) => ((lon - minLon) / (maxLon - minLon)) * W
  const y = (lat: number) => ((maxLat - lat) / (maxLat - minLat)) * H
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Map of the 119 monitored district centroids, coloured by province">
      {[25, 30, 35].map((lat) => (
        <g key={lat}>
          <line x1={0} x2={W} y1={y(lat)} y2={y(lat)} stroke="rgba(255,255,255,0.08)" strokeDasharray="2 4" />
          <text x={4} y={y(lat) - 4} fill="rgba(255,255,255,0.35)" fontSize="10">{lat}°N</text>
        </g>
      ))}
      {[65, 70, 75].map((lon) => (
        <g key={lon}>
          <line y1={0} y2={H} x1={x(lon)} x2={x(lon)} stroke="rgba(255,255,255,0.08)" strokeDasharray="2 4" />
          <text x={x(lon) + 4} y={H - 6} fill="rgba(255,255,255,0.35)" fontSize="10">{lon}°E</text>
        </g>
      ))}
      {DISTRICTS.map(([id, name, province, lat, lon]) => (
        <circle key={id} cx={x(lon)} cy={y(lat)} r={4.2} fill={PROVINCE_COLOUR[province] ?? '#cbd5e1'} fillOpacity={0.85} stroke="rgba(5,13,28,0.9)" strokeWidth={1}>
          <title>{`${name} · ${province}`}</title>
        </circle>
      ))}
    </svg>
  )
}

export default function Home() {
  const { isAuthenticated, user } = useAuth()
  // Signed out, every "start" control scrolls to the three portal cards.
  const start = isAuthenticated ? homeFor(user?.role) : '#portals'
  const provinces = provinceCounts()

  return (
    <div id="top" className="min-h-screen bg-canvas text-content">
      <LandingNav />

      {/* HERO ============================================================ */}
      <section className="relative overflow-hidden bg-[hsl(var(--gv-overlay))] text-white">
        <div className="absolute inset-0 gv-grid opacity-[0.06]" aria-hidden="true" />
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{ background: 'radial-gradient(ellipse 60% 70% at 72% 45%, rgba(56,189,248,0.14), transparent 70%), radial-gradient(ellipse 50% 50% at 10% 90%, rgba(52,211,153,0.08), transparent 70%)' }}
        />
        <div className="relative mx-auto grid min-h-[100svh] max-w-7xl items-center gap-6 px-4 pb-16 pt-24 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:pt-16">
          <div className="gv-enter relative z-panel">
            <span className="inline-flex items-center gap-2 rounded-sm border border-white/15 bg-white/[0.06] px-2.5 py-1 backdrop-blur">
              <span aria-hidden="true" className="gv-pulse h-1.5 w-1.5 rounded-full bg-sev-ok" />
              <span className="text-micro font-semibold uppercase tracking-[0.2em] text-white/75">
                Satellite intelligence · Pakistan
              </span>
            </span>
            <h1 className="mt-7 text-[clamp(2.4rem,5.4vw,4.6rem)] font-semibold leading-[1.02] tracking-[-0.035em]">
              SEE THE EARTH.
              <br />
              <span className="bg-gradient-to-r from-[hsl(var(--gv-accent))] to-[hsl(var(--gv-primary))] bg-clip-text text-transparent">
                UNDERSTAND THE RISKS.
              </span>
              <br />
              ACT SMARTER.
            </h1>
            <p className="mt-7 max-w-xl text-base leading-relaxed text-white/70">
              An intelligent satellite-powered platform for drought forecasting, flood monitoring, agricultural
              intelligence, and disaster risk assessment across Pakistan.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-3">
              <Link
                href={start}
                className="gv-press group inline-flex items-center gap-2.5 rounded bg-white px-6 py-3.5 text-sm font-semibold text-[hsl(var(--gv-overlay))] transition-all duration-gv hover:gap-4"
              >
                {isAuthenticated ? 'Open your dashboard' : 'Get Started'}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <a
                href="#features"
                className="gv-press inline-flex items-center gap-2 rounded border border-white/25 px-6 py-3.5 text-sm font-semibold text-white/90 transition-colors duration-gv hover:bg-white/10"
              >
                Explore Platform
              </a>
            </div>
            <dl className="gv-stagger mt-12 grid max-w-lg grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-4">
              {[
                { k: '119', v: 'districts watched' },
                { k: 'Daily', v: 'updates' },
                { k: '7-day', v: 'drought forecast' },
                { k: 'Field', v: 'reports from officers' },
              ].map((s) => (
                <div key={s.v}>
                  <dt className="gv-numeric text-2xl font-semibold leading-none">{s.k}</dt>
                  <dd className="mt-1.5 text-caption text-white/50">{s.v}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="relative h-[46vh] min-h-[320px] lg:h-[78vh]">
            <GlobeHero />
            <p className="pointer-events-none absolute inset-x-0 bottom-0 text-center text-micro tracking-wider text-white/35">
              Dots: the 119 districts we monitor
            </p>
          </div>
        </div>
      </section>

      {/* PORTALS ========================================================= */}
      {!isAuthenticated && (
        <section id="portals" aria-labelledby="portals-heading" className="scroll-mt-14 bg-canvas py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="mx-auto max-w-2xl text-center">
              <p className="text-micro font-semibold uppercase tracking-[0.22em] text-brand">Sign in</p>
              <h2 id="portals-heading" className="mt-3 text-display-sm font-semibold tracking-[-0.025em]">
                Choose your portal
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-content-muted">
                Each portal is built for one kind of account. Pick yours to sign in.
              </p>
            </div>
            <div className="mt-12">
              <PortalCards />
            </div>
          </div>
        </section>
      )}

      {/* ABOUT =========================================================== */}
      <section id="about" className="scroll-mt-14 border-t border-line bg-canvas py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Reveal>
            <SectionLabel index="01">About GeoVision AI</SectionLabel>
            <div className="mt-8 grid gap-8 lg:grid-cols-2 lg:items-end">
              <h2 className="max-w-2xl text-display-sm font-semibold tracking-[-0.025em]">
                Satellite evidence, district by district, for the people who act on it
              </h2>
              <p className="max-w-xl text-sm leading-relaxed text-content-muted">
                GeoVision AI uses free satellite images to spot drought, floods, heat and crop stress in every
                district of Pakistan. The team sees the whole country; field officers see their own districts and
                report what they find on the ground, so every warning can be confirmed or corrected.
              </p>
            </div>
          </Reveal>
          <ul className="gv-stagger mt-12 grid gap-px overflow-hidden rounded border border-line bg-line sm:grid-cols-2 lg:grid-cols-5">
            {ABOUT.map((a) => (
              <li key={a.title} className="bg-surface p-6">
                <a.icon className="h-5 w-5 text-brand" aria-hidden="true" />
                <h3 className="mt-4 text-sm font-semibold">{a.title}</h3>
                <p className="mt-2 text-caption leading-relaxed text-content-muted">{a.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* FEATURES ======================================================== */}
      <section id="features" className="scroll-mt-14 border-t border-line bg-surface py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Reveal>
            <SectionLabel index="02">Platform capabilities</SectionLabel>
            <div className="mt-8 grid gap-6 lg:grid-cols-2 lg:items-end">
              <h2 className="max-w-2xl text-display-sm font-semibold tracking-[-0.025em]">
                What GeoVision AI does
              </h2>
              <p className="max-w-xl text-sm leading-relaxed text-content-muted lg:justify-self-end">
                Six tools that work together to warn early about drought and floods. Each one shows honestly how
                ready it is.
              </p>
            </div>
          </Reveal>
          <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f, i) => (
              <Reveal as="li" key={f.title} delayMs={(i % 3) * 60} className="gv-lift flex flex-col rounded border border-line bg-canvas p-6">
                <div className="flex items-start justify-between gap-3">
                  <span aria-hidden="true" className="flex h-10 w-10 items-center justify-center rounded border border-line bg-surface">
                    <f.icon className={cn('h-5 w-5', f.tone)} />
                  </span>
                  <span className={cn('rounded-sm border px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wider', STATUS[f.status].className)}>
                    {STATUS[f.status].label}
                  </span>
                </div>
                <h3 className="mt-5 text-base font-semibold tracking-tight">{f.title}</h3>
                <p className="mt-2 flex-1 text-caption leading-relaxed text-content-muted">{f.body}</p>
                {f.note && <p className="mt-3 border-t border-line-subtle pt-3 text-micro leading-relaxed text-content-subtle">{f.note}</p>}
              </Reveal>
            ))}
          </ul>
        </div>
      </section>

      {/* HOW IT WORKS ==================================================== */}
      <section id="how" className="scroll-mt-14 border-t border-line bg-canvas py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Reveal>
            <SectionLabel index="03">How it works</SectionLabel>
            <h2 className="mt-8 max-w-2xl text-display-sm font-semibold tracking-[-0.025em]">From orbit to action in five steps</h2>
          </Reveal>
          <ol className="mt-12 grid gap-4 md:grid-cols-5">
            {WORKFLOW.map((s, i) => (
              <Reveal as="li" key={s.title} delayMs={i * 80} className="relative">
                <div className="h-full rounded border border-line bg-surface p-5">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 items-center justify-center rounded-full bg-brand/10 text-brand">
                      <s.icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="gv-index text-caption font-bold text-content-subtle">0{i + 1}</span>
                  </div>
                  <h3 className="mt-4 text-sm font-semibold">{s.title}</h3>
                  <p className="mt-2 text-caption leading-relaxed text-content-muted">{s.body}</p>
                </div>
                {i < WORKFLOW.length - 1 && (
                  <ArrowRight aria-hidden="true" className="absolute -right-3.5 top-1/2 z-panel hidden h-5 w-5 -translate-y-1/2 rounded-full bg-canvas p-0.5 text-brand md:block" />
                )}
              </Reveal>
            ))}
          </ol>
        </div>
      </section>

      {/* TECHNOLOGY ====================================================== */}
      <section id="technology" className="scroll-mt-14 border-t border-line bg-surface py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Reveal>
            <SectionLabel index="04">Technology</SectionLabel>
            <h2 className="mt-8 max-w-2xl text-display-sm font-semibold tracking-[-0.025em]">Public Earth observation, read at source</h2>
          </Reveal>
          <div className="mt-12 divide-y divide-line border-y border-line">
            {SOURCES.map((s) => (
              <div key={s.id} className="grid grid-cols-1 gap-3 py-5 transition-colors duration-gv hover:bg-surface-sunken md:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,0.7fr)_minmax(0,2.4fr)] md:items-center md:gap-6 md:px-3">
                <div className="flex items-center gap-3.5">
                  <s.icon className={`h-5 w-5 shrink-0 ${s.tone}`} aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold tracking-tight">{s.name}</div>
                    <code className="text-micro tracking-wide text-content-subtle">{s.id}</code>
                  </div>
                </div>
                <div className="text-caption text-content-muted">{s.band}</div>
                <div className="gv-numeric text-caption font-medium">{s.resolution}</div>
                <div className="text-caption leading-relaxed text-content-muted">{s.reads}</div>
              </div>
            ))}
          </div>
          <div className="mt-12 grid gap-6 lg:grid-cols-2">
            <Reveal className="gv-bracket rounded border border-line bg-canvas p-5">
              <h3 className="mb-3 text-sm font-semibold">Each district compared with itself</h3>
              <AnomalySignal />
              <p className="mt-3 border-t border-line-subtle pt-3 text-micro leading-relaxed text-content-subtle">
                Illustrative series showing the detection rule, not a reading from any district.
              </p>
            </Reveal>
            <Reveal delayMs={80} className="gv-bracket rounded border border-line bg-canvas p-5">
              <h3 className="mb-3 text-sm font-semibold">How often each sensor sees the ground</h3>
              <RevisitTimeline />
              <p className="mt-3 border-t border-line-subtle pt-3 text-micro leading-relaxed text-content-subtle">
                Nominal schedule, not an acquisition log. Cloud can void an optical scene, which is why radar carries
                the flood signal.
              </p>
            </Reveal>
          </div>
        </div>
      </section>

      {/* PAKISTAN ======================================================== */}
      <section id="pakistan" className="relative scroll-mt-14 overflow-hidden border-t border-line bg-[hsl(var(--gv-overlay))] py-24 text-white">
        <div className="absolute inset-0 gv-grid opacity-[0.06]" aria-hidden="true" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SectionLabel index="05" dark>Pakistan monitoring</SectionLabel>
          <div className="mt-8 grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-center">
            <Reveal>
              <h2 className="text-display-sm font-semibold tracking-[-0.025em]">{DISTRICTS.length} districts, every day</h2>
              <p className="mt-5 text-sm leading-relaxed text-white/65">
                Every district in the platform&rsquo;s boundary set is monitored, each against its own history. Daily
                rainfall records reach back to 2016; vegetation, temperature and radar products follow each
                sensor&rsquo;s own revisit.
              </p>
              <p className="mt-4 text-sm leading-relaxed text-white/45">
                Boundaries are FAO GAUL 2015 level 2, which predates later boundary changes and excludes
                Gilgit-Baltistan and Azad Jammu &amp; Kashmir: {TOTAL_AREA_KM2.toLocaleString('en-US')} km², roughly
                89% of Pakistan by area.
              </p>
              <ul className="mt-8 grid grid-cols-2 gap-px overflow-hidden rounded border border-white/10 bg-white/10">
                {provinces.map((p) => (
                  <li key={p.province} className="flex items-center gap-3 bg-[hsl(var(--gv-overlay))] p-4">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: PROVINCE_COLOUR[p.province] }} aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="gv-numeric block text-xl font-semibold leading-none">{p.count}</span>
                      <span className="mt-1 block truncate text-caption text-white/50">{p.province}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Reveal>
            <Reveal delayMs={100} className="rounded border border-white/10 bg-white/[0.03] p-4">
              <DistrictMap />
              <p className="mt-2 text-micro text-white/40">District centroids to scale. Hover a point for its name.</p>
            </Reveal>
          </div>
        </div>
      </section>

      {/* CTA ============================================================= */}
      <section className="border-t border-line bg-canvas py-24">
        <Reveal className="mx-auto max-w-3xl px-4 text-center sm:px-6">
          <h2 className="text-display-sm font-semibold tracking-[-0.03em]">Open the platform</h2>
          <p className="mt-4 text-sm leading-relaxed text-content-muted">
            Analysts get the national command centre; field officers get a dashboard for their own districts and a
            way to report what they see. Access requires an account issued by your administrator.
          </p>
          <Link
            href={start}
            className="gv-press group mt-9 inline-flex items-center gap-2.5 rounded bg-brand px-7 py-3.5 text-sm font-semibold text-brand-fg transition-all duration-gv hover:gap-4 hover:bg-brand-hover"
          >
            {isAuthenticated ? 'Open your dashboard' : 'Login to GeoVision AI'}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </Reveal>
      </section>

      {/* FOOTER ========================================================== */}
      <footer id="contact" className="scroll-mt-14 border-t border-line bg-surface py-12">
        <div className="mx-auto grid max-w-7xl gap-10 px-4 sm:px-6 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <div>
            <div className="flex items-center gap-2.5">
              <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-sm bg-gradient-to-br from-brand to-accent text-white">
                <Satellite className="h-3.5 w-3.5" />
              </span>
              <span className="text-sm font-semibold">GeoVision AI</span>
            </div>
            <p className="mt-4 max-w-sm text-caption leading-relaxed text-content-muted">
              Satellite-based monitoring of drought, flood, agricultural stress and disaster risk for the districts of
              Pakistan. Indicators are derived from satellite measurement and are not official disaster warnings.
            </p>
          </div>
          <nav aria-label="Footer">
            <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Platform</h3>
            <ul className="mt-3 space-y-2 text-caption">
              {[
                ['About', '#about'],
                ['Features', '#features'],
                ['How it works', '#how'],
                ['Technology', '#technology'],
                ['Coverage', '#pakistan'],
              ].map(([label, href]) => (
                <li key={href}><a href={href} className="text-content-muted hover:text-content">{label}</a></li>
              ))}
              <li><Link href={start} className="font-medium text-brand hover:underline">{isAuthenticated ? 'Dashboard' : 'Login'}</Link></li>
            </ul>
          </nav>
          <div>
            <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Contact and access</h3>
            <p className="mt-3 text-caption leading-relaxed text-content-muted">
              Accounts, including field officer accounts and their districts, are issued by your organisation&rsquo;s
              GeoVision administrator. Existing users can sign in with their account or Google.
            </p>
            <h3 className="mt-6 text-micro font-semibold uppercase tracking-wider text-content-subtle">Data credits</h3>
            <p className="mt-3 text-caption leading-relaxed text-content-muted">
              ESA Copernicus (Sentinel-1, Sentinel-2) · NASA MODIS · UCSB Climate Hazards Center (CHIRPS) · FAO GAUL ·
              processed with Google Earth Engine.
            </p>
          </div>
        </div>
      </footer>
    </div>
  )
}

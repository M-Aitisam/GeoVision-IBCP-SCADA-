// packages/dashboard/src/components/landing/Globe3D.tsx
'use client'

// The landing hero: Earth in orthographic projection, Pakistan's 119 monitored
// districts lit at their real centroids, and a satellite on a near-polar orbit
// sweeping a sensor swath across the country.
//
// Plain canvas 2D and a few dozen lines of spherical geometry instead of a 3D
// engine: the scene is a sphere, some points and one orbit, and three.js would
// add ~150 KB gzipped to draw that. Everything is projected per frame from
// latitude/longitude, so it is real perspective on a real sphere, just without
// a WebGL dependency.
//
// Budget rules: the loop runs only while the canvas is on screen and the tab
// is visible; device pixel ratio is capped; under prefers-reduced-motion, on
// low-memory / low-core devices or with Save-Data on, one still frame is drawn
// and nothing animates. Drag rotates the globe horizontally; vertical touch
// movement still scrolls the page.
import { useEffect, useRef } from 'react'
import { DISTRICTS } from './districts'

type Vec3 = [number, number, number]

const DEG = Math.PI / 180
/** Pakistan, roughly: the point the camera keeps returning to. */
const HOME_LAT = 30
const HOME_LON = 69
/** The platform's region of interest (stated on the landing page). */
const ROI = { minLat: 24, maxLat: 37, minLon: 61, maxLon: 77 }

/** Earth-fixed unit vector for a latitude/longitude, in degrees. */
export function toVec(lat: number, lon: number): Vec3 {
  const p = lat * DEG
  const l = lon * DEG
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)]
}

/**
 * Camera frame for a view centred on (lat0, lon0): returns [x, y, depth], with
 * x to the right, y up and depth > 0 on the visible hemisphere.
 */
export function project(v: Vec3, lat0: number, lon0: number): Vec3 {
  const p0 = lat0 * DEG
  const l0 = lon0 * DEG
  // Rotate about the polar axis so lon0 faces the viewer...
  const x1 = v[0] * Math.cos(-l0) - v[1] * Math.sin(-l0)
  const y1 = v[0] * Math.sin(-l0) + v[1] * Math.cos(-l0)
  const z1 = v[2]
  // ...then tilt so lat0 is at the centre.
  const depth = x1 * Math.cos(p0) + z1 * Math.sin(p0)
  const up = -x1 * Math.sin(p0) + z1 * Math.cos(p0)
  return [y1, up, depth]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function norm(a: Vec3): Vec3 {
  const n = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / n, a[1] / n, a[2] / n]
}

export function shouldAnimate(): boolean {
  if (typeof window === 'undefined') return false
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } }
  if (nav.connection?.saveData) return false
  if ((nav.deviceMemory ?? 8) <= 2) return false
  if ((nav.hardwareConcurrency ?? 8) <= 2) return false
  return true
}

// The orbit: a great circle through Pakistan, tilted 8° off the meridian, the
// shape of a sun-synchronous (98°) pass. Satellite altitude is exaggerated so
// the orbit reads at this scale.
const HOME = toVec(HOME_LAT, HOME_LON)
const NORTH: Vec3 = [0, 0, 1]
const EAST = norm(cross(NORTH, HOME))
const MERIDIAN = norm(cross(HOME, EAST))
const TILT = 8 * DEG
const ORBIT_U = HOME
const ORBIT_V = norm([
  MERIDIAN[0] * Math.cos(TILT) + EAST[0] * Math.sin(TILT),
  MERIDIAN[1] * Math.cos(TILT) + EAST[1] * Math.sin(TILT),
  MERIDIAN[2] * Math.cos(TILT) + EAST[2] * Math.sin(TILT),
])
const ORBIT_R = 1.32

function orbitPoint(theta: number, r = 1): Vec3 {
  return [
    r * (ORBIT_U[0] * Math.cos(theta) + ORBIT_V[0] * Math.sin(theta)),
    r * (ORBIT_U[1] * Math.cos(theta) + ORBIT_V[1] * Math.sin(theta)),
    r * (ORBIT_U[2] * Math.cos(theta) + ORBIT_V[2] * Math.sin(theta)),
  ]
}

const POINTS = DISTRICTS.map((d) => ({ v: toVec(d[3], d[4]) }))

export default function Globe3D({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const animate = shouldAnimate()
    let width = 0
    let height = 0
    let dpr = 1
    let frame = 0
    let running = false
    let visible = true
    let last = performance.now()
    let t = 0
    // Drag state: an offset added to the automatic swing, with inertia.
    let drag = 0
    let velocity = 0
    let dragging = false
    let lastX = 0
    const trail: Vec3[] = []

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      dpr = Math.min(window.devicePixelRatio || 1, width < 640 ? 1.5 : 2)
      width = rect.width
      height = rect.height
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      if (!running) draw()
    }

    function draw() {
      if (!ctx || width === 0) return
      const R = Math.min(width, height) * 0.36
      const cx = width / 2
      const cy = height / 2
      const lon0 = HOME_LON - 18 + 26 * Math.sin(t * 0.07) + drag
      const lat0 = 18 + 4 * Math.sin(t * 0.05)
      const P = (v: Vec3, r = 1) => {
        const [x, y, d] = project(v, lat0, lon0)
        return { x: cx + x * R * r, y: cy - y * R * r, d }
      }

      ctx.clearRect(0, 0, width, height)

      // Atmosphere.
      const halo = ctx.createRadialGradient(cx, cy, R * 0.95, cx, cy, R * 1.45)
      halo.addColorStop(0, 'rgba(56, 189, 248, 0.28)')
      halo.addColorStop(0.35, 'rgba(56, 189, 248, 0.08)')
      halo.addColorStop(1, 'rgba(56, 189, 248, 0)')
      ctx.fillStyle = halo
      ctx.beginPath()
      ctx.arc(cx, cy, R * 1.45, 0, Math.PI * 2)
      ctx.fill()

      // Orbit, far side: drawn before the planet so the planet hides it.
      const theta = t * 0.32
      const orbitPath = (front: boolean) => {
        ctx.beginPath()
        let started = false
        for (let i = 0; i <= 180; i++) {
          const a = (i / 180) * Math.PI * 2
          const p = P(orbitPoint(a, ORBIT_R), ORBIT_R)
          const inFront = p.d > -0.05
          if (inFront !== front) {
            started = false
            continue
          }
          if (!started) {
            ctx.moveTo(p.x, p.y)
            started = true
          } else ctx.lineTo(p.x, p.y)
        }
      }
      ctx.setLineDash([2, 5])
      ctx.strokeStyle = 'rgba(148, 197, 255, 0.18)'
      ctx.lineWidth = 1
      orbitPath(false)
      ctx.stroke()

      // The planet: lit from the upper left, night side falling to deep navy.
      const body = ctx.createRadialGradient(cx - R * 0.45, cy - R * 0.5, R * 0.1, cx, cy, R)
      body.addColorStop(0, '#1d3a5f')
      body.addColorStop(0.55, '#0e2340')
      body.addColorStop(1, '#050d1c')
      ctx.fillStyle = body
      ctx.beginPath()
      ctx.arc(cx, cy, R, 0, Math.PI * 2)
      ctx.fill()

      // Graticule every 15°, visible hemisphere only.
      ctx.setLineDash([])
      ctx.lineWidth = 0.6
      ctx.strokeStyle = 'rgba(148, 197, 255, 0.13)'
      const line = (pts: Vec3[]) => {
        ctx.beginPath()
        let pen = false
        for (const v of pts) {
          const p = P(v)
          if (p.d <= 0) {
            pen = false
            continue
          }
          if (!pen) {
            ctx.moveTo(p.x, p.y)
            pen = true
          } else ctx.lineTo(p.x, p.y)
        }
        ctx.stroke()
      }
      for (let lat = -75; lat <= 75; lat += 15) {
        line(Array.from({ length: 73 }, (_, i) => toVec(lat, -180 + i * 5)))
      }
      for (let lon = -180; lon < 180; lon += 15) {
        line(Array.from({ length: 37 }, (_, i) => toVec(-90 + i * 5, lon)))
      }

      // The region of interest, traced on the surface.
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)'
      ctx.lineWidth = 1
      ctx.setLineDash([4, 3])
      const roi: Vec3[] = []
      for (let lon = ROI.minLon; lon <= ROI.maxLon; lon += 1) roi.push(toVec(ROI.minLat, lon))
      for (let lat = ROI.minLat; lat <= ROI.maxLat; lat += 1) roi.push(toVec(lat, ROI.maxLon))
      for (let lon = ROI.maxLon; lon >= ROI.minLon; lon -= 1) roi.push(toVec(ROI.maxLat, lon))
      for (let lat = ROI.maxLat; lat >= ROI.minLat; lat -= 1) roi.push(toVec(lat, ROI.minLon))
      line(roi)
      ctx.setLineDash([])

      // Satellite and sub-satellite point.
      const satV = orbitPoint(theta, ORBIT_R)
      const sat = P(satV, ORBIT_R)
      const groundV = orbitPoint(theta, 1)
      const ground = P(groundV)
      if (animate) {
        trail.push(groundV)
        if (trail.length > 70) trail.shift()
      }

      // Ground track: the last stretch of the sub-satellite path, fading out.
      for (let i = 1; i < trail.length; i++) {
        const a = P(trail[i - 1])
        const b = P(trail[i])
        if (a.d <= 0 || b.d <= 0) continue
        ctx.strokeStyle = `rgba(52, 211, 153, ${(i / trail.length) * 0.5})`
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(a.x, a.y)
        ctx.lineTo(b.x, b.y)
        ctx.stroke()
      }

      // District centroids. Brighter when the swath is overhead.
      for (const pt of POINTS) {
        const p = P(pt.v)
        if (p.d <= 0) continue
        const dist = Math.hypot(pt.v[0] - groundV[0], pt.v[1] - groundV[1], pt.v[2] - groundV[2])
        const lit = ground.d > 0 ? Math.max(0, 1 - dist / 0.09) : 0
        const r = 1.1 + p.d * 1.1 + lit * 1.6
        ctx.fillStyle = `rgba(110, 231, 183, ${0.35 + p.d * 0.45 + lit * 0.2})`
        ctx.beginPath()
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
        ctx.fill()
        if (lit > 0.2) {
          ctx.fillStyle = `rgba(110, 231, 183, ${lit * 0.18})`
          ctx.beginPath()
          ctx.arc(p.x, p.y, r * 3.2, 0, Math.PI * 2)
          ctx.fill()
        }
      }

      // Rim light on the sphere edge.
      const rim = ctx.createRadialGradient(cx, cy, R * 0.82, cx, cy, R)
      rim.addColorStop(0, 'rgba(56, 189, 248, 0)')
      rim.addColorStop(1, 'rgba(56, 189, 248, 0.22)')
      ctx.fillStyle = rim
      ctx.beginPath()
      ctx.arc(cx, cy, R, 0, Math.PI * 2)
      ctx.fill()

      // Orbit, near side.
      ctx.setLineDash([2, 5])
      ctx.strokeStyle = 'rgba(148, 197, 255, 0.4)'
      ctx.lineWidth = 1
      orbitPath(true)
      ctx.stroke()
      ctx.setLineDash([])

      const satVisible = sat.d > -0.05 || Math.hypot(sat.x - cx, sat.y - cy) > R
      if (satVisible) {
        // Sensor swath down to the ground, only when the footprint is on the
        // visible face.
        if (ground.d > 0) {
          const ux = ground.x - sat.x
          const uy = ground.y - sat.y
          const len = Math.hypot(ux, uy) || 1
          const nx = -uy / len
          const ny = ux / len
          const w = R * 0.09
          const swath = ctx.createLinearGradient(sat.x, sat.y, ground.x, ground.y)
          swath.addColorStop(0, 'rgba(52, 211, 153, 0.35)')
          swath.addColorStop(1, 'rgba(52, 211, 153, 0.03)')
          ctx.fillStyle = swath
          ctx.beginPath()
          ctx.moveTo(sat.x, sat.y)
          ctx.lineTo(ground.x + nx * w, ground.y + ny * w)
          ctx.lineTo(ground.x - nx * w, ground.y - ny * w)
          ctx.closePath()
          ctx.fill()
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.6)'
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.ellipse(ground.x, ground.y, w, w * 0.45, Math.atan2(uy, ux) + Math.PI / 2, 0, Math.PI * 2)
          ctx.stroke()
        }
        // The spacecraft: a body and two solar panels along the track.
        const tangent = P(orbitPoint(theta + 0.02, ORBIT_R), ORBIT_R)
        const ang = Math.atan2(tangent.y - sat.y, tangent.x - sat.x)
        ctx.save()
        ctx.translate(sat.x, sat.y)
        ctx.rotate(ang + Math.PI / 2)
        ctx.fillStyle = 'rgba(148, 197, 255, 0.9)'
        ctx.fillRect(-11, -2, 7, 4)
        ctx.fillRect(4, -2, 7, 4)
        ctx.fillStyle = '#f8fafc'
        ctx.fillRect(-3, -3, 6, 6)
        ctx.restore()
        ctx.fillStyle = 'rgba(248, 250, 252, 0.25)'
        ctx.beginPath()
        ctx.arc(sat.x, sat.y, 9, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    const loop = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05)
      last = now
      t += dt
      if (!dragging) {
        drag += velocity * dt
        velocity *= Math.pow(0.08, dt) // inertia decays over ~1 s
      }
      draw()
      frame = requestAnimationFrame(loop)
    }
    const start = () => {
      if (running || !animate || !visible || document.hidden) return
      running = true
      last = performance.now()
      frame = requestAnimationFrame(loop)
    }
    const stop = () => {
      running = false
      cancelAnimationFrame(frame)
    }

    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null
    observer?.observe(canvas)
    resize()
    t = 2 // a pleasant first frame: the orbit already over the country

    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting
            if (visible) start()
            else stop()
          })
        : null
    io?.observe(canvas)
    const onVisibility = () => (document.hidden ? stop() : start())
    document.addEventListener('visibilitychange', onVisibility)

    const onDown = (e: PointerEvent) => {
      dragging = true
      lastX = e.clientX
      velocity = 0
      canvas.setPointerCapture(e.pointerId)
    }
    const onMove = (e: PointerEvent) => {
      if (!dragging) return
      const dx = e.clientX - lastX
      lastX = e.clientX
      const deg = -(dx / Math.max(width, 1)) * 160
      drag += deg
      velocity = deg * 60
      if (!running) draw()
    }
    const onUp = (e: PointerEvent) => {
      dragging = false
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId)
    }
    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointercancel', onUp)

    start()
    if (!animate) draw()

    return () => {
      stop()
      observer?.disconnect()
      io?.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onUp)
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label="Rotating globe with Pakistan's 119 monitored districts marked, and a satellite on a near-polar orbit scanning the country"
      className={className}
      style={{ width: '100%', height: '100%', touchAction: 'pan-y', cursor: 'grab' }}
    />
  )
}

// packages/dashboard/src/lib/emailPolicy.ts
//
// Strict email rules. Mirrors packages/backend/app/core/email_policy.py, which
// is authoritative; the two must agree or the form would accept what the API
// refuses. See that module for the reasoning, including the trade that a
// genuine two-letter domain (hp.com) is refused along with typos like gc.com.

const GENERIC_TLDS = `
  com org net edu gov mil int info biz name pro aero coop museum mobi asia
  jobs tel travel cat app dev io ai cloud online site tech store xyz live
  news email global agency digital company world today life network systems
  services solutions group center academy institute university school
  education foundation africa health media studio software consulting
`.split(/\s+/).filter(Boolean)

const COUNTRY_TLDS = new Set(
  `
  ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi
  bj bm bn bo bq br bs bt bw by bz ca cc cd cf cg ch ci ck cl cm cn co cr cu
  cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo fr ga
  gb gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id
  ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la
  lb lc li lk lr ls lt lu lv ly ma mc md me mf mg mh mk ml mm mn mo mp mq mr
  ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg
  ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk
  sl sm sn so sr ss st su sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt
  tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw
  `.split(/\s+/).filter(Boolean)
)

const KNOWN_TLDS = new Set(GENERIC_TLDS.concat(Array.from(COUNTRY_TLDS)))

/** In "uni.edu.pk" the registrable name is "uni", not "edu". */
const COUNTRY_SECOND_LEVEL = new Set(
  'com org net edu gov ac co mil gob gouv go or ne nic res web biz info'.split(' ')
)

const MIN_NAME = 3
const MIN_NAME_UNDER_SECOND_LEVEL = 2
const LOCAL_MAX = 64
const LOCAL = /^[A-Za-z0-9_](?:[A-Za-z0-9._%+-]*[A-Za-z0-9_])?$/
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/

/** Error message for the address, or null when it passes every rule. */
export function emailError(raw: string): string | null {
  const email = raw.trim()
  const at = email.lastIndexOf('@')
  if (at < 1 || at === email.length - 1) return 'Enter a valid email address (for example: name@org.pk).'

  const local = email.slice(0, at)
  if (local.length > LOCAL_MAX || local.includes('..') || !LOCAL.test(local)) {
    return 'The part before @ may contain only letters, digits and . _ % + - and must start and end with a letter or digit.'
  }

  const domain = email.slice(at + 1).toLowerCase()
  const labels = domain.split('.')
  if (labels.length < 2) return 'Include a domain with a dot (for example: name@org.pk).'
  if (!labels.every((l) => LABEL.test(l))) return 'The email domain contains an invalid part.'

  const tld = labels[labels.length - 1]
  if (!KNOWN_TLDS.has(tld)) {
    return `'.${tld}' is not a recognised top-level domain (for example: .com, .pk, .org).`
  }

  const underSecondLevel =
    COUNTRY_TLDS.has(tld) && labels.length >= 3 && COUNTRY_SECOND_LEVEL.has(labels[labels.length - 2])
  const name = underSecondLevel ? labels[labels.length - 3] : labels[labels.length - 2]
  const minimum = underSecondLevel ? MIN_NAME_UNDER_SECOND_LEVEL : MIN_NAME
  if (name.length < minimum) {
    return `'${domain}' does not look like a real mail domain — check for a typo (gmail.com, not gc.com).`
  }
  return null
}

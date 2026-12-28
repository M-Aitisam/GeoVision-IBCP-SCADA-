// packages/dashboard/src/lib/themeScript.ts
//
// Applies the stored theme before the first paint. Kept out of ThemeContext
// because the root layout, a server component, inlines it. It must agree with
// resolve() and applyTheme() there.
export const THEME_STORAGE_KEY = 'ibcp-theme-preference-v2'

export const THEME_SCRIPT = `try{var t=localStorage.getItem('${THEME_STORAGE_KEY}');if(t==='dark'||(t==='system'&&matchMedia('(prefers-color-scheme: dark)').matches)){var r=document.documentElement;r.setAttribute('data-theme','dark');r.classList.add('dark')}}catch(e){}`

const paths = {
  github: <path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.88c-2.78.6-3.37-1.18-3.37-1.18-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.35 1.09 2.92.83.09-.65.35-1.09.64-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02A9.55 9.55 0 0 1 12 6.82a9.5 9.5 0 0 1 2.5.34c1.91-1.3 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.86v2.76c0 .27.18.58.69.48A10 10 0 0 0 12 2Z" stroke="none" fill="currentColor" />,
  linkedin: <path d="M6.5 8.5H3.2V19h3.3V8.5ZM4.85 3A1.92 1.92 0 1 0 4.85 6.84 1.92 1.92 0 0 0 4.85 3ZM20 13c0-3.17-1.69-4.65-3.95-4.65-1.82 0-2.63 1-3.08 1.7V8.5H9.68V19h3.29v-5.2c0-1.37.26-2.7 1.96-2.7 1.67 0 1.69 1.57 1.69 2.79V19H20v-6Z" stroke="none" fill="currentColor" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  left: <path d="M19 12H5m6 6-6-6 6-6" />,
  external: <path d="M5 19 19 5M6 5h13v13" />,
  down: <path d="M12 4v16m-7-7 7 7 7-7" />,
  up: <path d="M12 20V4m-7 7 7-7 7 7" />,
  pin: <><path d="M20 10c0 5.5-8 12-8 12S4 15.5 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.8" /></>,
  mail: <><rect x="2.5" y="4.5" width="19" height="15" rx="3" /><path d="m3 6 9 7 9-7" /></>,
  trophy: <path d="M7 3h10v5c0 4-2 7-5 7s-5-3-5-7zM7 5H3v2a5 5 0 0 0 5 5m9-7h4v2a5 5 0 0 1-5 5m-4 3v6m-5 0h10" />,
  briefcase: <><rect x="2" y="7" width="20" height="14" rx="3" /><path d="M8 7V5c0-1.4.6-2 2-2h4c1.4 0 2 .6 2 2v2M2 12q10 4 20 0m-10 1v3" /></>,
  search: <><circle cx="10.5" cy="10.5" r="7.25" /><path d="m16 16 5 5" /></>,
  expand: <path d="M3 10V3h7m4 0h7v7m0 4v7h-7M3 14v7h7" />,
};

export const Icon = ({ name }: { name: keyof typeof paths }) => (
  <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    {paths[name]}
  </svg>
);

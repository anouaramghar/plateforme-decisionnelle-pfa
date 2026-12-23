/** True in the public demo build (`npm run build:demo`), which has no server behind it. */
export const IS_DEMO = import.meta.env.MODE === 'demo'

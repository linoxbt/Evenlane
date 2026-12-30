import * as events from './events/index.js';

/** The app only posts alerts and shows its Home tab: no commands, shortcuts or message handlers. */
export const registerListeners = (app, deps) => {
  events.register(app, deps);
};

import { createAppHomeOpenedCallback } from './app-home-opened.js';

export const register = (app, deps) => {
  app.event('app_home_opened', createAppHomeOpenedCallback(deps));
};

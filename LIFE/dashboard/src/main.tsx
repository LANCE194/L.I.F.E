import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import '@fontsource-variable/inter';
import App from './App';
import './index.css';
import { registerServiceWorker } from './offline/serviceWorker';

// Emergency offline mode: the app and the tracking models are stored on this computer.
registerServiceWorker();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* Route changes run as transitions: the current page stays on screen until the next one is ready. */}
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
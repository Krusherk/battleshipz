import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';

// Minimal entry point. Styling is owned by the UI layer (src/App.tsx /
// src/styles.css) — this file only mounts the app.
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

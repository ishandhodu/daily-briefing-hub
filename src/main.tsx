import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import Legal from './Legal';
import './index.css';

// /privacy and /terms are public pages; everything else is the app.
const path = window.location.pathname.replace(/\/+$/, '');
const legal = path === '/privacy' ? 'privacy' : path === '/terms' ? 'terms' : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {legal ? <Legal page={legal} /> : <App />}
  </StrictMode>,
);

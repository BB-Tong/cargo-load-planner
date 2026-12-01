import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initLocale } from './i18n';
import { bootstrap } from './io/bootstrap';
import { SmartPackApp } from './smartpack/SmartPackApp';
import './index.css';

initLocale();
bootstrap();

const isLegacy =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mode') === 'legacy';

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isLegacy ? <App /> : <SmartPackApp />}</StrictMode>,
);

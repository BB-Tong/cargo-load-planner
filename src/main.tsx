import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initLocale } from './i18n';
import { SmartPackApp } from './smartpack/SmartPackApp';
import './index.css';

initLocale();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SmartPackApp />
  </StrictMode>,
);

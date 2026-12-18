import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initLocale } from './i18n';
import { SmartPackApp } from './smartpack/SmartPackApp';
import { ensureSmartPackPrintHost } from './smartpack/pages/Workbench3DPage';
import './index.css';

initLocale();
// R8-P0-1: create the independent print host as a sibling of #root so the global
// `@media print { #root { display: none } }` rule cannot hide formal construction sheets.
ensureSmartPackPrintHost(document);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SmartPackApp />
  </StrictMode>,
);

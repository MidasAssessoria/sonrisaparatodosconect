/** Entrada de desarrollo del banco de medición del odontograma 3D (sin router, sin sesión). */
import '@conecta/ui/estilos.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BancoOdontograma } from './BancoOdontograma.js';

const raiz = document.getElementById('raiz');
if (!raiz) throw new Error('Falta el elemento #raiz');
createRoot(raiz).render(
  <StrictMode>
    <BancoOdontograma />
  </StrictMode>,
);

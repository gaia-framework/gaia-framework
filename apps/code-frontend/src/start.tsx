/// <reference types="vite/client" />
if (import.meta.env.MODE === 'calendar') void import('./main');
else void import('./Workbench');

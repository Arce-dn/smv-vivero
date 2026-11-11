// Arranca el SMV en modo demostración (sin Docker): bus y repositorios en memoria + simulador.
process.env.MODO = 'demo';
await import('./main.js');

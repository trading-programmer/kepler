// The owner's other Keplers as this process has them (index.js startKeplers), or null while that is off.
let net = null;
export const keplers = () => net;
export const useKeplers = (n) => { net = n; };

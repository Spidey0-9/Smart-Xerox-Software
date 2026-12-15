declare module '*.sql?raw' {
  const sqlContent: string;
  export default sqlContent;
}

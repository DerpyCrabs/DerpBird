declare module '*.css' {
  const css: string;
  export default css;
}

interface Window {
  ladybird?: {
    sendMessage(name: string, data?: unknown): void;
  };
}

declare module 'crypto' {
  const crypto: any;
  export default crypto;
}

declare module 'fs' {
  const fs: any;
  export default fs;
}

declare module 'http' {
  const http: any;
  export default http;
}

declare module 'path' {
  const path: any;
  export default path;
}

declare module 'url' {
  export const fileURLToPath: any;
}

declare module 'readline' {
  const readline: any;
  export default readline;
}

declare module 'child_process' {
  export const spawn: any;
  export const execFileSync: any;
}

declare module 'events' {
  export class EventEmitter {
    on(...args: any[]): this;
    emit(...args: any[]): boolean;
  }
}

declare module 'os' {
  const os: any;
  export default os;
}

declare module 'node:test' {
  const test: any;
  export default test;
}

declare module 'node:assert/strict' {
  const assert: any;
  export default assert;
}

declare var process: any;
declare var Buffer: any;

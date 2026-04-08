import { spawn } from 'child_process';
import readline from 'readline';
import { EventEmitter } from 'events';
export class CodexAppServerClient extends EventEmitter {
    pending;
    nextRequestId;
    ready;
    child;
    constructor() {
        super();
        this.pending = new Map();
        this.nextRequestId = 1;
        this.ready = this.start();
    }
    async start() {
        this.child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
            stdio: ['pipe', 'pipe', 'pipe'],
            env: { ...process.env },
        });
        this.child.on('exit', (code, signal) => {
            const error = new Error(`codex app-server exited (code=${code}, signal=${signal})`);
            for (const { reject } of this.pending.values()) {
                reject(error);
            }
            this.pending.clear();
            this.emit('exit', error);
        });
        const stdout = readline.createInterface({ input: this.child.stdout });
        stdout.on('line', (line) => {
            if (!line.trim()) {
                return;
            }
            let message;
            try {
                message = JSON.parse(line);
            }
            catch {
                this.emit('stderr', `Malformed stdout line: ${line}`);
                return;
            }
            this.handleMessage(message);
        });
        const stderr = readline.createInterface({ input: this.child.stderr });
        stderr.on('line', (line) => {
            this.emit('stderr', line);
        });
        await this.rawRequest('initialize', {
            clientInfo: {
                name: 'codex_claw',
                title: 'Codex Claw',
                version: '0.1.0',
            },
            capabilities: {
                experimentalApi: true,
            },
        });
    }
    handleMessage(message) {
        if (Object.prototype.hasOwnProperty.call(message, 'id')) {
            const entry = this.pending.get(message.id);
            if (!entry) {
                return;
            }
            this.pending.delete(message.id);
            if (message.error) {
                entry.reject(new Error(message.error.message || 'JSON-RPC request failed'));
                return;
            }
            entry.resolve(message.result);
            return;
        }
        if (message.method) {
            this.emit('notification', message);
        }
    }
    async request(method, params) {
        await this.ready;
        return this.rawRequest(method, params);
    }
    async rawRequest(method, params) {
        return await new Promise((resolve, reject) => {
            const id = this.nextRequestId++;
            this.pending.set(id, { resolve, reject });
            const payload = JSON.stringify({
                jsonrpc: '2.0',
                id,
                method,
                params,
            });
            this.child.stdin.write(payload + '\n');
        });
    }
}

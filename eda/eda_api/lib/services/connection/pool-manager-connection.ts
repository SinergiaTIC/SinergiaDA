import { Pool, PoolOptions, createPool } from "mysql2/promise";
import { QueryCancelledError } from './request-cancellation';

export interface PoolMetadata {
    queueLimit?: number;
}

interface PoolGateWaiter {
    grant: () => void;
    reject: (err: any) => void;
    signal?: AbortSignal;
}

interface PoolGate {
    limit: number;
    maxQueue: number;
    active: number;
    queue: PoolGateWaiter[];
}

class PoolManagerConnection {
    private pools: { [key: string]: Pool } = {};
    private poolMetadata: { [key: string]: PoolMetadata } = {};
    private gates: { [key: string]: PoolGate } = {};

    // Crear un pool para una base de datos específica
    createPool(databaseName: string, config: PoolOptions, metadata?: PoolMetadata): Pool {
        const existing = this.pools[databaseName];
        if (existing) return existing;

        const pool = createPool(config);
        this.pools[databaseName] = pool;
        this.poolMetadata[databaseName] = {
            queueLimit: metadata?.queueLimit ?? config.queueLimit
        };
        if (!this.gates[databaseName]) {
            this.gates[databaseName] = {
                limit: config.connectionLimit || 10,
                maxQueue: this.poolMetadata[databaseName].queueLimit || 0,
                active: 0,
                queue: []
            };
        }
        return pool;
    }

    // Obtener el pool para una base de datos específica
    getPool(databaseName: string): Pool | undefined {
        return this.pools[databaseName];
    }

    // Admission gate in front of the mysql2 pool: at most `limit` queries run
    // at once, so a cancelled waiter can be removed before it ever reaches
    // the pool queue (mysql2 offers no dequeue for queued queries).
    acquirePoolSlot(databaseName: string, signal?: AbortSignal): Promise<() => void> {
        const gate = this.gates[databaseName] || (this.gates[databaseName] = {
            limit: 10,
            maxQueue: this.poolMetadata[databaseName]?.queueLimit || 0,
            active: 0,
            queue: []
        });

        return new Promise((resolve, reject) => {
            if (signal?.aborted) {
                reject(new QueryCancelledError());
                return;
            }
            if (gate.maxQueue > 0 && gate.active >= gate.limit && gate.queue.length >= gate.maxQueue) {
                reject(new Error('Queue limit reached.'));
                return;
            }

            let settled = false;
            const waiter: PoolGateWaiter = {
                signal,
                grant: () => {
                    if (settled) return;
                    settled = true;
                    signal?.removeEventListener('abort', onAbort);
                    gate.active++;
                    let released = false;
                    resolve(() => {
                        if (released) return;
                        released = true;
                        gate.active--;
                        this.pumpGate(gate);
                    });
                },
                reject: (err: any) => {
                    if (settled) return;
                    settled = true;
                    signal?.removeEventListener('abort', onAbort);
                    reject(err);
                }
            };
            const onAbort = () => {
                const index = gate.queue.indexOf(waiter);
                if (index >= 0) gate.queue.splice(index, 1);
                waiter.reject(new QueryCancelledError());
            };

            gate.queue.push(waiter);
            signal?.addEventListener('abort', onAbort, { once: true });
            this.pumpGate(gate);
        });
    }

    private pumpGate(gate: PoolGate): void {
        while (gate.active < gate.limit && gate.queue.length > 0) {
            const waiter = gate.queue.shift();
            if (waiter.signal?.aborted) {
                waiter.reject(new QueryCancelledError());
                continue;
            }
            waiter.grant();
        }
    }
}

// Singleton para la gestión de pools de conexiones
export class PoolManagerConnectionSingleton {
    private static instance: PoolManagerConnection;

    static getInstance(): PoolManagerConnection {
        if (!PoolManagerConnectionSingleton.instance) {
            PoolManagerConnectionSingleton.instance = new PoolManagerConnection();
        }
        return PoolManagerConnectionSingleton.instance;
    }
}

import express from 'express';
import cors from 'cors';
import fileUpload from 'express-fileupload';
import { NextFunction, Request, Response } from 'express';
import { callInterceptor } from './services/call-interceptor';
import errorMiddleware from './middleware/error.middleware';
import cluster from 'cluster';

import Router from './router';

const path = require('path');
const database = require('../config/database.config');
const mongoose = require('mongoose');
const compression = require('compression');
import * as EdaScheduler from './EdaScheduler';

class App {
    public app: express.Application;
    public mongoUrl: string = database.url;

    constructor() {
        this.app = express();
        this.initApplication();
        this.mongoSetup();
        this.app.use(compression());
        this.app.use(callInterceptor);
        this.app.use(Router);
        this.app.use(errorMiddleware);
    }

    private initApplication(): void {
        // View Engine
        this.app.set('view', path.join(__dirname, 'views'));
        this.app.set('view engine', 'pug');

        // Body Parser
        this.app.use(express.json({ limit: '200mb' }));
        this.app.use(express.urlencoded({ limit: '200mb', extended: true, parameterLimit: 1000000 }));

        // Cors
        this.app.use(cors());
        this.app.use((req: Request, res: Response, next: NextFunction) => {
            res.header("Access-Control-Allow-Origin", "*");
            res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept");
            res.header("Acces-Controll-Allow-Methods", "POST, GET, PUT, DELETE, OPTIONS");
            next();
        });

        // File Upload
        this.app.use(fileUpload());

        // Jobs: solo en el primer worker para evitar ejecuciones duplicadas en cluster
        if (cluster.isMaster || (cluster.worker && cluster.worker.id === 1)) {
            EdaScheduler.initJobs();
        }
    }

    private mongoSetup(): void {
        mongoose.Promise = global.Promise;
        let lastErrorAt = 0;
        let lastErrorMessage = '';
        // Alternative: one sanitized line per distinct MongoDB error; the
        // driver retry loop must not flood the log with full object dumps.
        const logMongoError = (err: any): void => {
            const message = String((err && (err.message || err.toString())) || 'unknown_error')
                .replace(/\s+/g, ' ')
                .substring(0, 300);
            const now = Date.now();
            if (message === lastErrorMessage && now - lastErrorAt < 60000) return;
            lastErrorMessage = message;
            lastErrorAt = now;
            const code = err?.code !== undefined && err?.code !== null ? String(err.code) : '-';
            const authFailure = err?.code === 18 || /authentication failed/i.test(message);
            console.error(`[MONGO-ERROR] code=${code} fatal=${authFailure} message="${message}"${authFailure ? ' detail="check MongoDB credentials and authSource in the database configuration"' : ''}`);
        };
        mongoose.connection.on('error', logMongoError);
        mongoose.connect(this.mongoUrl, {
            useNewUrlParser: true,
            useUnifiedTopology: true
        }).then(() => {
            console.log('\n\x1b[34m=====\x1b[0m \x1b[32mSuccessfully connected to the database \x1b[0m \x1b[34m=====\x1b[0m\n');
        }).catch((err: any) => {
            logMongoError(err);
            console.log('\n\x1b[34m=====\x1b[0m \x1b[31mCould not connect to the database. Exiting now... \x1b[0m \x1b[34m=====\x1b[0m\n');
            process.exit();
        });
    }
}

export default new App().app;

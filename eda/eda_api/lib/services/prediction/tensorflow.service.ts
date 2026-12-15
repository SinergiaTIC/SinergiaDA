import type * as TensorFlowTypes from '@tensorflow/tfjs';

let tensorflowModule: typeof import('@tensorflow/tfjs');

// Lazy-load TensorFlow.js on first prediction to keep it out of startup memory.
// Every method that uses tf must obtain it from here, so a load failure surfaces
// as a normal error in that method and the forecast fallbacks keep working.
function loadTensorflow(): typeof import('@tensorflow/tfjs') {
    if (!tensorflowModule) tensorflowModule = require('@tensorflow/tfjs');
    return tensorflowModule;
}

export class TensorflowService {

    /**
     * Punto de entrada principal.
     * Decide si usar params manuales (LSTM fijo) o automáticos (con fallback).
     */
    static async forecast(dataset: number[], steps: number, tfParams?: {epochs: number, lookback: number, learningRate: number}, referenceDatasets?: number[][]): Promise<number[]> {
        console.log('\n╔══════════════════════════════════════════════════════════');
        console.log('║  TENSORFLOW FORECAST — START');
        console.log('╠══════════════════════════════════════════════════════════');
        console.log(`║  Dataset points:         ${dataset.length}`);
        console.log(`║  Steps to forecast:      ${steps}`);
        console.log(`║  Reference columns:      ${referenceDatasets ? referenceDatasets.length : 0}`);
        console.log(`║  Mode:                   ${tfParams ? 'MANUAL (user params)' : 'AUTOMATIC'}`);
        if (tfParams) {
            console.log(`║  Epochs (manual):        ${tfParams.epochs}`);
            console.log(`║  Lookback (manual):      ${tfParams.lookback}`);
            console.log(`║  Learning rate (manual): ${tfParams.learningRate}`);
        }
        console.log(`║  Dataset (first 5):      [${dataset.slice(0, 5).join(', ')}${dataset.length > 5 ? ', ...' : ''}]`);
        console.log(`║  Dataset (last 5):       [${dataset.slice(-5).join(', ')}]`);
        console.log('╚══════════════════════════════════════════════════════════\n');

        if (!Array.isArray(dataset) || dataset.length < 4) {
            throw new Error('Insufficient dataset for forecasting (minimum 4 values)');
        }

        if (dataset.some(v => !isFinite(v) || isNaN(v))) {
            throw new Error('Dataset contains invalid values');
        }

        // Con params manuales: LSTM directo, sin fallback
        if (tfParams) {
            return await TensorflowService.lstmForecast(dataset, steps, tfParams, referenceDatasets);
        }

        // Sin params: LSTM → red densa → tendencia lineal
        try {
            return await TensorflowService.lstmForecast(dataset, steps, undefined, referenceDatasets);
        } catch (err) {
            console.warn('\n⚠️  LSTM failed, falling back to dense network:', (err as Error).message);
            try {
                return await TensorflowService.denseForecast(dataset, steps);
            } catch (err2) {
                console.warn('\n⚠️  Dense network failed, falling back to linear trend:', (err2 as Error).message);
                return TensorflowService.linearFallback(dataset, steps);
            }
        }
    }

    /**
     * Modelo LSTM con salida directa multi-paso.
     *
     * Mejoras aplicadas:
     *  - Dropout(0.2) tras LSTM: evita overfitting con pocas muestras (ambos modos)
     *  - Early stopping (patience 15 manual / 10 auto): para cuando el loss converge (ambos modos)
     *  - Fórmula de épocas auto corregida: más muestras → más épocas, no menos (solo auto)
     *  - Salida directa multi-paso: nunca se alimenta de sus propias predicciones (ambos modos)
     */
    private static async lstmForecast(
        dataset: number[],
        steps: number,
        tfParams?: {epochs: number, lookback: number, learningRate: number},
        referenceDatasets?: number[][]
    ): Promise<number[]> {
        const tf = loadTensorflow();
        console.log('\n┌─────────────────────────────────────────────────────────');
        console.log('│  LSTM FORECAST');
        console.log('└─────────────────────────────────────────────────────────');

        const useMultivariate = referenceDatasets && referenceDatasets.length > 0;
        const numFeatures = 1 + (useMultivariate ? referenceDatasets!.length : 0);

        console.log(`\n[1/7] MODE: ${useMultivariate ? `MULTIVARIATE (${numFeatures} features: target + ${referenceDatasets!.length} refs)` : 'UNIVARIATE (1 feature: target only)'}`);

        // ── NORMALIZACIÓN ──────────────────────────────────────────────
        const { normalized: normTarget, min, max } = TensorflowService.normalize(dataset);
        const normRefs: number[][] = useMultivariate
            ? referenceDatasets!.map(ref => TensorflowService.normalize(ref).normalized)
            : [];

        console.log('\n[2/7] NORMALIZATION (min-max → range [0, 1])');
        console.log(`  TARGET  min=${min}  max=${max}  range=${max - min}`);
        console.log(`  formula: norm_value = (value - min) / (max - min)`);
        console.log(`  normalized (first 5): [${normTarget.slice(0, 5).map(v => v.toFixed(4)).join(', ')}${normTarget.length > 5 ? ', ...' : ''}]`);
        console.log(`  normalized (last 5):  [${normTarget.slice(-5).map(v => v.toFixed(4)).join(', ')}]`);
        if (useMultivariate) {
            referenceDatasets!.forEach((refOrig, i) => {
                const refMin = Math.min(...refOrig);
                const refMax = Math.max(...refOrig);
                console.log(`  REF[${i}]  min=${refMin}  max=${refMax}  range=${refMax - refMin}`);
                console.log(`         normalized (last 5): [${normRefs[i].slice(-5).map(v => v.toFixed(4)).join(', ')}]`);
            });
        }

        // ── CORRELACIÓN Y FILTRADO DE REFERENCIAS ─────────────────────
        const pearsonValues: number[] = [];
        if (useMultivariate) {
            console.log('\n[2b/7] REFERENCE ATTRIBUTE CORRELATION');
            console.log('  Pearson correlation with TARGET:');
            console.log('  (-1 = fully inverse | 0 = no relation | +1 = fully direct)');
            console.log('  ─────────────────────────────────────────────────────────────');

            const targetMean = dataset.reduce((a, b) => a + b, 0) / dataset.length;
            const targetStd  = Math.sqrt(dataset.reduce((s, v) => s + (v - targetMean) ** 2, 0) / dataset.length) || 1;

            referenceDatasets!.forEach((refOrig, i) => {
                const n = Math.min(dataset.length, refOrig.length);
                const refMean = refOrig.reduce((a, b) => a + b, 0) / refOrig.length;
                const refStd  = Math.sqrt(refOrig.reduce((s, v) => s + (v - refMean) ** 2, 0) / refOrig.length) || 1;

                const pearson = refOrig.slice(0, n).reduce((sum, rv, idx) => {
                    return sum + ((dataset[idx] - targetMean) / targetStd) * ((rv - refMean) / refStd);
                }, 0) / n;

                pearsonValues.push(pearson);

                const absP = Math.abs(pearson);
                const strength = absP >= 0.7 ? 'HIGH' : absP >= 0.4 ? 'MODERATE' : absP >= 0.15 ? 'LOW' : 'VERY LOW';
                const warning  = absP < 0.15 ? '  << very low correlation, may add noise' : '';

                console.log(`  REF[${i}]  Pearson = ${pearson.toFixed(4)}  |  ${strength}${warning}`);

                const showN = Math.min(8, n);
                const targetLast = dataset.slice(-showN);
                const refLast    = refOrig.slice(-showN);
                console.log(`         Last ${showN} pairs (target | ref[${i}]):`);
                targetLast.forEach((tv, idx) => {
                    console.log(`           [${idx + 1}]  ${tv}  |  ${refLast[idx]}`);
                });
            });

            console.log('  ─────────────────────────────────────────────────────────────');
            console.log(`  All references are fed into the model. Low-correlation attributes may add noise.`);
        }


        // ── WINDOW SIZE ────────────────────────────────────────────────
        let windowSize = tfParams?.lookback
            ? Math.min(tfParams.lookback, normTarget.length - 1)
            : Math.min(Math.max(5, Math.floor(normTarget.length / 10)), 60);

        const windowSizeRaw = windowSize;
        windowSize = Math.min(windowSize, Math.max(2, normTarget.length - steps - 1));

        console.log('\n[3/7] WINDOW SIZE (model input window)');
        if (tfParams?.lookback) {
            console.log(`  manual lookback:             ${tfParams.lookback}`);
            console.log(`  capped at dataset.length-1:  min(${tfParams.lookback}, ${normTarget.length - 1}) = ${windowSizeRaw}`);
        } else {
            console.log(`  auto calculation:           min(max(5, floor(${normTarget.length}/10)), 60)`);
            console.log(`                            = min(max(5, ${Math.floor(normTarget.length / 10)}), 60) = ${windowSizeRaw}`);
        }
        console.log(`  adjusted to keep at least 1 training sample:`);
        console.log(`    max(2, dataset.length - steps - 1) = max(2, ${normTarget.length} - ${steps} - 1) = ${Math.max(2, normTarget.length - steps - 1)}`);
        console.log(`    windowSize final = min(${windowSizeRaw}, ${Math.max(2, normTarget.length - steps - 1)}) = ${windowSize}`);

        if (normTarget.length < windowSize + steps + 1) {
            console.log(`\n❌ Insufficient dataset: ${normTarget.length} < ${windowSize} + ${steps} + 1 = ${windowSize + steps + 1}`);
            throw new Error('Dataset too short for direct LSTM forecasting with the requested steps');
        }

        // ── VENTANAS DE ENTRENAMIENTO ──────────────────────────────────
        const xs: number[][][] = [];
        const ys: number[][] = [];

        for (let i = 0; i <= normTarget.length - windowSize - steps; i++) {
            const windowVectors: number[][] = [];
            for (let t = i; t < i + windowSize; t++) {
                const vec = [normTarget[t]];
                normRefs.forEach(ref => vec.push(ref[t]));
                windowVectors.push(vec);
            }
            xs.push(windowVectors);
            ys.push(normTarget.slice(i + windowSize, i + windowSize + steps));
        }

        console.log('\n[4/7] TRAINING SAMPLES');
        console.log(`  loop: i = 0 to ${normTarget.length} - ${windowSize} - ${steps} = ${normTarget.length - windowSize - steps}`);
        console.log(`  total samples generated: ${xs.length}`);
        console.log(`  shape input tensor:  [${xs.length}, ${windowSize}, ${numFeatures}]  (samples × timesteps × features)`);
        console.log(`  shape output tensor: [${xs.length}, ${steps}]  (samples × steps to forecast)`);
        if (xs.length > 0) {
            console.log(`  sample[0] input  (normalized): ${JSON.stringify(xs[0].map(v => v.map(x => +x.toFixed(4))))}`);
            console.log(`  sample[0] target (normalized): [${ys[0].map(v => v.toFixed(4)).join(', ')}]`);
            if (xs.length > 1) {
                console.log(`  sample[${xs.length - 1}] input  (normalized): ${JSON.stringify(xs[xs.length - 1].map(v => v.map(x => +x.toFixed(4))))}`);
                console.log(`  sample[${xs.length - 1}] target (normalized): [${ys[ys.length - 1].map(v => v.toFixed(4)).join(', ')}]`);
            }
        }

        const inputTensor = tf.tensor3d(xs);
        const outputTensor = tf.tensor2d(ys);

        // ── ARQUITECTURA Y PARÁMETROS ──────────────────────────────────
        const lstmUnits    = tfParams ? 64 : 32;
        const batchSize    = Math.min(32, xs.length);
        const learningRate = tfParams?.learningRate || 0.01;
        const patience     = tfParams ? 15 : 10;

        // Fórmula de épocas corregida para automático:
        //   Objetivo: ~500 pasos de gradiente totales
        //   Pasos por época = ceil(muestras / batchSize)
        //   Épocas necesarias = ceil(500 / pasos_por_epoch)
        //   Con pocas muestras → más épocas; con muchas → menos (correcto)
        const stepsPerEpoch    = Math.ceil(xs.length / batchSize);
        const epochsAuto       = Math.min(300, Math.max(50, Math.ceil(500 / stepsPerEpoch)));
        const epochs           = tfParams?.epochs || epochsAuto;

        console.log('\n[5/7] ARCHITECTURE AND TRAINING');
        console.log(`  Layer 1: LSTM(units=${lstmUnits}, inputShape=[${windowSize}, ${numFeatures}])`);
        console.log(`  Layer 2: Dropout(rate=0.2)  ← prevents overfitting (both modes)`);
        if (tfParams) {
            console.log(`  Layer 3: Dense(units=32, activation=relu)  ← extra layer for manual params`);
            console.log(`  Layer 4: Dense(units=${steps})  ← direct output (${steps} values at once)`);
        } else {
            console.log(`  Layer 3: Dense(units=${steps})  ← direct output (${steps} values at once)`);
        }
        console.log(`  Optimizer:  Adam(lr=${learningRate})`);
        console.log(`  Loss:       MSE (Mean Squared Error)`);
        if (tfParams?.epochs) {
            console.log(`  Epochs:     ${epochs}  ← manual`);
        } else {
            console.log(`  Epochs:     ${epochs}  ← auto (corrected):`);
            console.log(`              stepsPerEpoch = ceil(${xs.length}/${batchSize}) = ${stepsPerEpoch}`);
            console.log(`              epochs = min(300, max(50, ceil(500/${stepsPerEpoch}))) = ${epochsAuto}`);
        }
        console.log(`  Batch size: ${batchSize}  ← min(32, ${xs.length} samples)`);
        console.log(`  Early stopping: patience=${patience}  ← stops when loss does not improve for ${patience} consecutive epochs`);

        // Seed fijo → resultados reproducibles entre ejecuciones
        const SEED = 42;

        const model = tf.sequential();
        model.add(tf.layers.lstm({
            units: lstmUnits,
            inputShape: [windowSize, numFeatures],
            returnSequences: false,
            kernelInitializer: tf.initializers.glorotUniform({ seed: SEED }),
            recurrentInitializer: tf.initializers.orthogonal({ seed: SEED }),
            biasInitializer: 'zeros',
        }));
        // Dropout tras LSTM: en cada epoch desactiva aleatoriamente el 20% de neuronas
        // Fuerza al modelo a aprender patrones robustos, no a memorizar las muestras
        model.add(tf.layers.dropout({ rate: 0.2, seed: SEED }));
        if (tfParams) {
            model.add(tf.layers.dense({ units: 32, activation: 'relu', kernelInitializer: tf.initializers.glorotUniform({ seed: SEED }) }));
        }
        model.add(tf.layers.dense({ units: steps, kernelInitializer: tf.initializers.glorotUniform({ seed: SEED }) }));

        model.compile({
            optimizer: tf.train.adam(learningRate),
            loss: 'meanSquaredError'
        });

        const earlyStop = tf.callbacks.earlyStopping({ monitor: 'loss', patience, verbose: 0 });

        console.log(`\n  Training...`);
        const history = await model.fit(inputTensor, outputTensor, {
            epochs,
            batchSize,
            shuffle: false,  // sin shuffle → orden de batches determinista
            verbose: 0,
            callbacks: [earlyStop]
        });

        const losses        = history.history['loss'] as number[];
        const actualEpochs  = losses.length;
        const stoppedEarly  = actualEpochs < epochs;
        const firstLoss     = losses[0];
        const lastLoss      = losses[actualEpochs - 1];

        console.log(`  Epochs run:         ${actualEpochs}/${epochs}${stoppedEarly ? `  ← early stopping triggered at epoch ${actualEpochs}` : '  (completed)'}`);
        console.log(`  Initial loss (epoch 1):         ${firstLoss.toFixed(6)}`);
        console.log(`  Final loss   (epoch ${actualEpochs}): ${lastLoss.toFixed(6)}`);
        console.log(`  Loss reduction:                 ${((1 - lastLoss / firstLoss) * 100).toFixed(1)}%`);
        if (stoppedEarly) {
            console.log(`  ℹ️  The model converged before reaching the max epochs — good sign.`);
        }

        // ── VENTANA FINAL (DATOS REALES) ───────────────────────────────
        const lastWindow: number[][] = normTarget.slice(-windowSize).map((v, idx) => {
            const vec = [v];
            normRefs.forEach(ref => vec.push(ref[ref.length - windowSize + idx]));
            return vec;
        });

        console.log('\n[6/7] FORECAST WINDOW (last window of REAL data)');
        console.log(`  Window size: ${windowSize} timesteps`);
        console.log(`  ⚠️  This is the ONLY model input — no previous prediction is used`);
        console.log(`\n  Timestep │ TARGET (real)  TARGET (norm)${useMultivariate ? referenceDatasets!.map((_, i) => `  REF[${i}] (real)  REF[${i}] (norm)`).join('') : ''}`);
        console.log(`  ${'─'.repeat(useMultivariate ? 60 + referenceDatasets!.length * 30 : 40)}`);
        const targetWindow = dataset.slice(-windowSize);
        lastWindow.forEach((vec, idx) => {
            const realTarget = targetWindow[idx];
            const normT      = vec[0].toFixed(4);
            let row = `  [t-${String(windowSize - idx).padStart(2, '0')}]   │ ${String(realTarget).padStart(14)}  ${normT.padStart(12)}`;
            if (useMultivariate) {
                referenceDatasets!.forEach((refOrig, ri) => {
                    const realRef = refOrig[refOrig.length - windowSize + idx];
                    const normRef = vec[ri + 1].toFixed(4);
                    row += `  ${String(realRef).padStart(14)}  ${normRef.padStart(12)}`;
                });
            }
            console.log(row);
        });
        if (useMultivariate) {
            console.log(`\n  Each row is an input vector: [target_norm${referenceDatasets!.map((_, i) => `, ref[${i}]_norm`).join('')}]`);
            console.log(`  The model receives ${windowSize} vectors of ${numFeatures} dimensions → shape [1, ${windowSize}, ${numFeatures}]`);
        }

        // ── PREDICCIÓN ─────────────────────────────────────────────────
        const inputFinal = tf.tensor3d([lastWindow]);
        const predTensor = model.predict(inputFinal) as TensorFlowTypes.Tensor;
        const predictions = Array.from(predTensor.dataSync());
        predTensor.dispose();

        // ── PESO DE ATRIBUTOS DE REFERENCIA (impacto por neutralización) ──
        if (useMultivariate) {
            console.log('\n[6b/7] REFERENCE ATTRIBUTE WEIGHT');
            console.log('  Method: neutralization — each feature is replaced with 0.5 (normalized midpoint)');
            console.log('  and the mean absolute change in predictions versus the baseline prediction is measured.');
            console.log('  A high weight = the model relies heavily on that attribute.\n');

            const impacts: number[] = [];
            for (let ri = 0; ri < normRefs.length; ri++) {
                const windowNeutralized = lastWindow.map(vec => {
                    const newVec = [...vec];
                    newVec[ri + 1] = 0.5; // neutralizar esta referencia al punto medio
                    return newVec;
                });
                const inputNeutralized = tf.tensor3d([windowNeutralized]);
                const neutralTensor = model.predict(inputNeutralized) as TensorFlowTypes.Tensor;
                const neutralPred = Array.from(neutralTensor.dataSync());
                inputNeutralized.dispose();
                neutralTensor.dispose();

                const impact = predictions.reduce((sum, v, i) => sum + Math.abs(v - neutralPred[i]), 0) / predictions.length;
                impacts.push(impact);
            }

            const totalImpact = impacts.reduce((a, b) => a + b, 0) || 1;
            console.log('  Attribute  Absolute impact    Relative weight Visual');
            console.log('  ────────────────────────────────────────────────────────');
            referenceDatasets!.forEach((_, ri) => {
                const pct = (impacts[ri] / totalImpact * 100);
                const bar = '█'.repeat(Math.max(1, Math.round(pct / 5)));
                console.log(`  REF[${ri}]     ${impacts[ri].toFixed(6)}           ${pct.toFixed(1).padStart(5)}%   ${bar}`);
            });
            console.log('  ────────────────────────────────────────────────────────');
            console.log('  ℹ️  Relative weight: % of the total impact on the final prediction.');
        }

        inputFinal.dispose();
        inputTensor.dispose();
        outputTensor.dispose();
        model.dispose();

        console.log('\n[7/7] RESULTS');
        console.log(`  RAW predictions (normalized, [0,1] space):`);
        console.log(`    [${predictions.map(v => v.toFixed(6)).join(', ')}]`);

        const denormalized = TensorflowService.denormalize(predictions, min, max);
        console.log(`\n  Denormalization: real_pred = norm_pred × (${max} - ${min}) + ${min}`);
        console.log(`  Denormalized predictions:`);
        console.log(`    [${denormalized.map(v => v.toFixed(4)).join(', ')}]`);

        if (tfParams) {
            const final = denormalized.map(pred => Math.round(pred * 100) / 100);
            console.log(`\n  Manual mode → NO clipping applied`);
            console.log(`  Final predictions:`);
            console.log(`    [${final.join(', ')}]`);
            console.log('\n╔══════════════════════════════════════════════════════════');
            console.log('║  TENSORFLOW FORECAST — END (LSTM, manual mode)');
            console.log('╚══════════════════════════════════════════════════════════\n');
            return final;
        }

        const validated = TensorflowService.validatePredictions(denormalized, dataset);
        console.log(`\n  Automatic mode → Clipping ±150% of the historical range`);
        console.log(`    lower bound: ${Math.min(...dataset) - (Math.max(...dataset) - Math.min(...dataset)) * 1.5}`);
        console.log(`    upper bound: ${Math.max(...dataset) + (Math.max(...dataset) - Math.min(...dataset)) * 1.5}`);
        console.log(`  Final predictions (after clipping):`);
        console.log(`    [${validated.join(', ')}]`);
        console.log('\n╔══════════════════════════════════════════════════════════');
        console.log('║  TENSORFLOW FORECAST — END (LSTM, automatic mode)');
        console.log('╚══════════════════════════════════════════════════════════\n');
        return validated;
    }

    /**
     * Fallback 1: Red neuronal densa con salida directa multi-paso.
     * También incluye Dropout y Early Stopping.
     */
    private static async denseForecast(dataset: number[], steps: number): Promise<number[]> {
        const tf = loadTensorflow();
        console.log('\n┌─────────────────────────────────────────────────────────');
        console.log('│  DENSE FORECAST (fallback 1)');
        console.log('└─────────────────────────────────────────────────────────');

        const { normalized, min, max } = TensorflowService.normalize(dataset);

        console.log(`\n[1/5] NORMALIZATION`);
        console.log(`  min=${min}, max=${max}, range=${max - min}`);

        let windowSize = Math.min(Math.max(3, Math.floor(dataset.length / 10)), 40);
        const windowSizeRaw = windowSize;
        windowSize = Math.min(windowSize, Math.max(2, normalized.length - steps - 1));

        console.log(`\n[2/5] WINDOW SIZE`);
        console.log(`  auto calc:    min(max(3, floor(${dataset.length}/10)), 40) = ${windowSizeRaw}`);
        console.log(`  adjusted:     min(${windowSizeRaw}, max(2, ${normalized.length}-${steps}-1)) = ${windowSize}`);

        if (normalized.length < windowSize + steps + 1) {
            console.log(`\n❌ Insufficient dataset: ${normalized.length} < ${windowSize + steps + 1}`);
            throw new Error('Dataset too short for direct dense network forecasting');
        }

        const xs: number[][] = [];
        const ys: number[][] = [];
        for (let i = 0; i <= normalized.length - windowSize - steps; i++) {
            xs.push(normalized.slice(i, i + windowSize));
            ys.push(normalized.slice(i + windowSize, i + windowSize + steps));
        }

        const batchSize     = Math.min(32, xs.length);
        const stepsPerEpoch = Math.ceil(xs.length / batchSize);
        const epochs        = Math.min(300, Math.max(50, Math.ceil(500 / stepsPerEpoch)));

        console.log(`\n[3/5] SAMPLES: ${xs.length}  shape input=[${xs.length},${windowSize}]  shape output=[${xs.length},${steps}]`);
        console.log(`\n[4/5] TRAINING: Dense(16,relu) → Dropout(0.2) → Dense(8,relu) → Dense(${steps})`);
        console.log(`  epochs=${epochs} (auto, corrected)  early stopping patience=10`);

        const inputTensor = tf.tensor2d(xs);
        const outputTensor = tf.tensor2d(ys);

        const SEED = 42;

        const model = tf.sequential();
        model.add(tf.layers.dense({ units: 16, activation: 'relu', inputShape: [windowSize], kernelInitializer: tf.initializers.glorotUniform({ seed: SEED }) }));
        model.add(tf.layers.dropout({ rate: 0.2, seed: SEED }));
        model.add(tf.layers.dense({ units: 8, activation: 'relu', kernelInitializer: tf.initializers.glorotUniform({ seed: SEED }) }));
        model.add(tf.layers.dense({ units: steps, kernelInitializer: tf.initializers.glorotUniform({ seed: SEED }) }));

        model.compile({ optimizer: tf.train.adam(0.01), loss: 'meanSquaredError' });

        const earlyStop = tf.callbacks.earlyStopping({ monitor: 'loss', patience: 10, verbose: 0 });

        const history = await model.fit(inputTensor, outputTensor, {
            epochs,
            batchSize,
            shuffle: false,
            verbose: 0,
            callbacks: [earlyStop]
        });

        const losses       = history.history['loss'] as number[];
        const actualEpochs = losses.length;
        console.log(`  Epochs run: ${actualEpochs}/${epochs}${actualEpochs < epochs ? ' (early stopping)' : ''}`);
        console.log(`  Initial loss: ${losses[0].toFixed(6)}  →  Final loss: ${losses[actualEpochs - 1].toFixed(6)}`);

        const lastWindow = normalized.slice(-windowSize);
        console.log(`\n[5/5] INPUT WINDOW (normalized): [${lastWindow.map(v => v.toFixed(4)).join(', ')}]`);
        console.log(`  Matching real data:               [${dataset.slice(-windowSize).join(', ')}]`);

        const input = tf.tensor2d([lastWindow]);
        const pred = model.predict(input) as TensorFlowTypes.Tensor;
        const predictions = Array.from(pred.dataSync());

        input.dispose();
        pred.dispose();
        inputTensor.dispose();
        outputTensor.dispose();
        model.dispose();

        const denormalized = TensorflowService.denormalize(predictions, min, max);
        const validated    = TensorflowService.validatePredictions(denormalized, dataset);

        console.log(`  RAW predictions (normalized):     [${predictions.map(v => v.toFixed(4)).join(', ')}]`);
        console.log(`  Denormalized predictions:         [${denormalized.map(v => v.toFixed(4)).join(', ')}]`);
        console.log(`  Final predictions (±150%):        [${validated.join(', ')}]`);

        return validated;
    }

    /**
     * Fallback 2: Tendencia lineal por mínimos cuadrados.
     */
    private static linearFallback(dataset: number[], steps: number): number[] {
        console.log('\n┌─────────────────────────────────────────────────────────');
        console.log('│  LINEAR FALLBACK (fallback 2)');
        console.log('└─────────────────────────────────────────────────────────');

        const windowSize = Math.min(10, dataset.length);
        const recentData = dataset.slice(-windowSize);
        const n    = recentData.length;
        const sumX = (n * (n - 1)) / 2;
        const sumY = recentData.reduce((a, b) => a + b, 0);
        const sumXY = recentData.reduce((sum, y, i) => sum + i * y, 0);
        const sumX2 = (n * (n - 1) * (2 * n - 1)) / 6;

        const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
        const last  = dataset[dataset.length - 1];

        console.log(`\n  Data used (last ${windowSize}): [${recentData.join(', ')}]`);
        console.log(`  n=${n}, sumX=${sumX}, sumY=${sumY.toFixed(4)}, sumXY=${sumXY.toFixed(4)}, sumX2=${sumX2}`);
        console.log(`  slope = (${n}×${sumXY.toFixed(4)} - ${sumX}×${sumY.toFixed(4)}) / (${n}×${sumX2} - ${sumX}²) = ${slope.toFixed(6)}`);
        console.log(`  last real value: ${last}`);
        console.log(`  formula: prediction[i] = ${last} + ${slope.toFixed(6)} × (i+1)`);

        const result = Array.from({ length: steps }, (_, i) => Math.round((last + slope * (i + 1)) * 100) / 100);

        console.log(`  Predictions: [${result.join(', ')}]`);
        console.log('\n╔══════════════════════════════════════════════════════════');
        console.log('║  TENSORFLOW FORECAST — END (linear fallback)');
        console.log('╚══════════════════════════════════════════════════════════\n');

        return result;
    }

    private static normalize(data: number[]): { normalized: number[], min: number, max: number } {
        const min   = Math.min(...data);
        const max   = Math.max(...data);
        const range = max - min || 1;
        return { normalized: data.map(v => (v - min) / range), min, max };
    }

    private static denormalize(data: number[], min: number, max: number): number[] {
        const range = max - min || 1;
        return data.map(v => v * range + min);
    }

    private static validatePredictions(predictions: number[], originalDataset: number[]): number[] {
        const minData = Math.min(...originalDataset);
        const maxData = Math.max(...originalDataset);
        const range   = maxData - minData;
        return predictions
            .map(pred => Math.max(minData - range * 1.5, Math.min(maxData + range * 1.5, pred)))
            .map(pred => Math.round(pred * 100) / 100);
    }
}

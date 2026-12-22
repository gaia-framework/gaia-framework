import { releaseLabel } from '../../shared/utils/diagnostics/release.js';
import { privateLogExporter, privateTraceExporter } from './privateExport.js';
import { randomUUID } from 'node:crypto';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { defaultResource, envDetector, resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import type { ConfigService } from '@gaia-framework/config';
import type { OTLPExporterNodeConfigBase } from '@opentelemetry/otlp-exporter-base/node-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { AggregationTemporality, createDenyListAttributesProcessor, InstrumentType, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { integrationAutoInstrumentationConfig } from './integrationTelemetry.js';

// Cumulative aggregation retains stale asynchronous observations across collections.
// A gauge is an absolute last value even when collected with delta temporality.
class GaiaMetricExporter extends OTLPMetricExporter {
  override selectAggregationTemporality(type: InstrumentType): AggregationTemporality {
    return type === InstrumentType.OBSERVABLE_GAUGE
      ? AggregationTemporality.DELTA
      : super.selectAggregationTemporality(type);
  }
}

function milliseconds(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 2_147_483_647 ? parsed : fallback;
}

export function createGaiaTelemetrySdk(configService: ConfigService): NodeSDK {
  const customResource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: configService.getString('logging.providers.otel.serviceName'),
    'service.instance.id': randomUUID(),
    'service.version': releaseLabel(),
    'deployment.environment': configService.getString('nodeEnv'),
  });
  const mergedResource = defaultResource().merge(customResource);
  const traceExporterOptions: OTLPExporterNodeConfigBase = {
    url: configService.getString('logging.providers.otel.endpoint'),
  };
  const traceExporter = new OTLPTraceExporter(traceExporterOptions);
  const logExporter = new OTLPLogExporter({
    url: configService.getString('logging.providers.otel.logEndpoint'),
  });
  const exportIntervalMillis = milliseconds(process.env.OTEL_METRIC_EXPORT_INTERVAL, 60_000);
  const exportTimeoutMillis = milliseconds(process.env.OTEL_METRIC_EXPORT_TIMEOUT, 30_000);
  const otlpMetricReader = new PeriodicExportingMetricReader({
    exportIntervalMillis,
    exportTimeoutMillis: Math.min(exportIntervalMillis, exportTimeoutMillis),
    exporter: new GaiaMetricExporter({
      url: configService.getString('logging.providers.otel.metricEndpoint'),
    }),
  });

  return new NodeSDK({
    traceExporter: privateTraceExporter(traceExporter),
    metricReaders: [otlpMetricReader],
    // The PG meter carries the database name both directly and as part of the pool name.
    views: [{
      meterName: '@opentelemetry/instrumentation-pg',
      attributesProcessors: [createDenyListAttributesProcessor(['db.namespace', 'db.client.connection.pool.name'])],
    }],
    instrumentations: [getNodeAutoInstrumentations(integrationAutoInstrumentationConfig())],
    // Automatic process and host detectors include user names, executable paths and command arguments.
    resourceDetectors: [envDetector],
    resource: mergedResource,
    logRecordProcessors: [new BatchLogRecordProcessor({ exporter: privateLogExporter(logExporter) })],
  });
}

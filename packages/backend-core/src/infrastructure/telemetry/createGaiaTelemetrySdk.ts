import { NodeSDK } from '@opentelemetry/sdk-node';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import type { ConfigService } from '@gaia-framework/config';
import type { OTLPExporterNodeConfigBase } from '@opentelemetry/otlp-exporter-base/node-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { integrationAutoInstrumentationConfig } from './integrationTelemetry.js';

export function createGaiaTelemetrySdk(configService: ConfigService): NodeSDK {
  const customResource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: configService.getString('logging.providers.otel.serviceName'),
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
  const otlpMetricReader = new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter({
      url: configService.getString('logging.providers.otel.metricEndpoint'),
    }),
  });

  return new NodeSDK({
    traceExporter,
    metricReaders: [otlpMetricReader],
    instrumentations: [getNodeAutoInstrumentations(integrationAutoInstrumentationConfig())],
    resource: mergedResource,
    logRecordProcessors: [new BatchLogRecordProcessor({ exporter: logExporter })],
  });
}

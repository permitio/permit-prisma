import winston from "winston";

interface LoggerOptions {
  debug?: boolean;
  service?: string;
  level?: string;
}

export function createLogger(options: LoggerOptions = {}): winston.Logger {
  const level = options.debug === true ? "debug" : (options.level ?? "info");
  const service = options.service ?? "permit-prisma";

  return winston.createLogger({
    level,
    format: winston.format.combine(
      winston.format.timestamp(),
      winston.format.errors({ stack: true }),
      winston.format.printf(({ timestamp, level: entryLevel, message, stack }) => {
        const trace = typeof stack === "string" ? `\n${stack}` : "";
        const prefix = `[${String(timestamp)}] [${service}] [${entryLevel.toUpperCase()}]`;
        return `${prefix}: ${String(message)}${trace}`;
      }),
    ),
    transports: [new winston.transports.Console()],
  });
}

export const logger = createLogger();

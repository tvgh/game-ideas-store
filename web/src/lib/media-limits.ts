// Decimal units. Deploy this file to both the media Worker and the Mac mini.
export const MB = 1_000_000;
export const GB = 1_000 * MB;
export const mediaLimits = Object.freeze({
  firstWarningGB: 9,
  secondWarningGB: 35,
  maxStorageGB: 40,
  dailyClassA: 5_000,
  maxSourceVideoMB: 100, // Exclusive upper bound for small videos. Equality goes to large.
  maxSourceImageMB: 24,
  maxUploadVideoMB: 20,
  maxUploadImageMB: 95,
});

export const maxStorageBytes = mediaLimits.maxStorageGB * GB;
export const maxVideoBytes = mediaLimits.maxUploadVideoMB * MB;

// Shared by the coordinator and all processing nodes. No upload credentials on workers.
export const mediaPool = Object.freeze({
  macRoot: "/Users/Shared/nas/bak/gameideavideo",
  linuxRoot: "/mnt/nas/bak/gameideavideo",
  largeTargetMB: 19,
  largePreset: "veryfast",
  largeThreads: 3,
  largeFPS: 24,
  largeAudioKbps: 64,
  largeMaxKbps: 1200,
  largeMinKbps: 96,
  largeAttempts: 3,
  largeDownloadSeconds: 3600,
  largeEncodeSeconds: 14400,
  minFreeGB: 2,
  macConcurrency: 2,
  nodeConcurrency: 1,
  macIntervalSeconds: 600,
  nodeIntervalSeconds: 300,
  heartbeatSeconds: 30,
  leaseSeconds: 900,
  retrySeconds: 3600,
  repeatRetrySeconds: 86400,
});

export const largeFromBytes = mediaLimits.maxSourceVideoMB * MB;
export const largeTargetBytes = mediaPool.largeTargetMB * MB;

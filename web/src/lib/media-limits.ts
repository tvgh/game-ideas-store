// Decimal units. Deploy this file to both the media Worker and the Mac mini.
export const MB = 1_000_000;
export const GB = 1_000 * MB;
export const mediaLimits = Object.freeze({
  firstWarningGB: 9,
  secondWarningGB: 35,
  maxStorageGB: 40,
  dailyClassA: 5_000,
  maxSourceVideoMB: 100,
  maxSourceImageMB: 24,
  maxUploadVideoMB: 20,
  maxUploadImageMB: 95,
});

export const maxStorageBytes = mediaLimits.maxStorageGB * GB;
export const maxVideoBytes = mediaLimits.maxUploadVideoMB * MB;

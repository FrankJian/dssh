import type { S3Profile } from "../models/s3";
import { reconcileRecords } from "../models/recordSnapshot.ts";

/** Preserve record identity across equivalent IPC snapshots, including omitted optional fields. */
export function reconcileS3Profiles(previous: S3Profile[], incoming: S3Profile[]): S3Profile[] {
  return reconcileRecords(previous, incoming);
}

import { InjectDisk } from "@nestjs/storage";

export const DISKS = { private: "private", public: "public" } as const;

export type DiskName = (typeof DISKS)[keyof typeof DISKS];

/** The private bucket: staging uploads, receipts, generated PDFs. */
export const InjectPrivateDisk = () => InjectDisk(DISKS.private);

/** The public bucket behind the CDN: avatars and logos. Worker only: injecting it in the api fails at startup. */
export const InjectPublicDisk = () => InjectDisk(DISKS.public);

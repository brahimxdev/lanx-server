import { InjectDisk } from "@nestjs/storage";

export const DISKS = { private: "private", public: "public" } as const;

export type DiskName = (typeof DISKS)[keyof typeof DISKS];

export const InjectPrivateDisk = () => InjectDisk(DISKS.private);

// Worker only: injecting it in the api fails at startup.
export const InjectPublicDisk = () => InjectDisk(DISKS.public);

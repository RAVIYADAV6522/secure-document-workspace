import mongoose, { Schema, Types } from 'mongoose';

export const ROLES = ['admin', 'editor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];
export const FILE_TYPES = ['pdf', 'csv', 'txt'] as const;
export type FileType = (typeof FILE_TYPES)[number];
export type GrantLevel = 'view' | 'edit';
export type SubjectType = 'user' | 'group';

export interface IUser {
  _id: Types.ObjectId;
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
}

export interface IGroup {
  _id: Types.ObjectId;
  name: string;
  memberIds: Types.ObjectId[];
}

export interface IGrant {
  subjectType: SubjectType;
  subjectId: Types.ObjectId;
  level: GrantLevel;
}

export interface IDocument {
  _id: Types.ObjectId;
  filename: string;
  fileType: FileType;
  ownerId: Types.ObjectId;
  size: number;
  currentVersion: number;
  versionCounter: number;
  grants: IGrant[];
  deletedAt: Date | null;
  deletedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IVersion {
  _id: Types.ObjectId;
  documentId: Types.ObjectId;
  number: number;
  storageKey: string;
  size: number;
  mimeType: string;
  uploadedBy: Types.ObjectId;
  createdAt: Date;
}

export interface IShareLink {
  _id: Types.ObjectId;
  documentId: Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdBy: Types.ObjectId;
  createdAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ROLES, required: true },
  },
  { timestamps: true },
);

const groupSchema = new Schema<IGroup>(
  {
    name: { type: String, required: true, unique: true, trim: true },
    memberIds: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [], index: true },
  },
  { timestamps: true },
);

const grantSchema = new Schema<IGrant>(
  {
    subjectType: { type: String, enum: ['user', 'group'], required: true },
    subjectId: { type: Schema.Types.ObjectId, required: true },
    level: { type: String, enum: ['view', 'edit'], required: true },
  },
  { _id: false },
);

const documentSchema = new Schema<IDocument>(
  {
    filename: { type: String, required: true },
    fileType: { type: String, enum: FILE_TYPES, required: true },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    size: { type: Number, default: 0 },
    currentVersion: { type: Number, default: 0 },
    versionCounter: { type: Number, default: 0 },
    grants: { type: [grantSchema], default: [] },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
documentSchema.index({ ownerId: 1, deletedAt: 1 });
documentSchema.index({ 'grants.subjectId': 1, deletedAt: 1 });
documentSchema.index({ deletedAt: 1 });

const versionSchema = new Schema<IVersion>(
  {
    documentId: { type: Schema.Types.ObjectId, ref: 'Document', required: true },
    number: { type: Number, required: true },
    storageKey: { type: String, required: true },
    size: { type: Number, required: true },
    mimeType: { type: String, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
versionSchema.index({ documentId: 1, number: 1 }, { unique: true });

const shareLinkSchema = new Schema<IShareLink>(
  {
    documentId: { type: Schema.Types.ObjectId, ref: 'Document', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const User = mongoose.model<IUser>('User', userSchema);
export const Group = mongoose.model<IGroup>('Group', groupSchema);
export const DocumentModel = mongoose.model<IDocument>('Document', documentSchema);
export const Version = mongoose.model<IVersion>('Version', versionSchema);
export const ShareLink = mongoose.model<IShareLink>('ShareLink', shareLinkSchema);

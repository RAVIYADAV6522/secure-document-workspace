import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { requireAdmin } from '../auth.js';
import { HttpError } from '../errors.js';
import { DocumentModel, Group, ROLES, User } from '../models.js';

/** People and groups for share pickers: available to roles that can share (admin, editor). */
export const directoryRouter = Router();
directoryRouter.get('/', async (req, res) => {
  if (req.auth!.user.role === 'viewer') throw new HttpError(403, 'Viewers cannot share documents.');
  const [users, groups] = await Promise.all([
    User.find().select('name role').sort({ name: 1 }).lean(),
    Group.find().select('name').sort({ name: 1 }).lean(),
  ]);
  res.json({
    users: users.map((u) => ({ id: String(u._id), name: u.name, role: u.role })),
    groups: groups.map((g) => ({ id: String(g._id), name: g.name })),
  });
});

export const adminRouter = Router();
adminRouter.use(requireAdmin);

const idParam = (s: string) => {
  if (!Types.ObjectId.isValid(s)) throw new HttpError(404, 'Not found');
  return new Types.ObjectId(s);
};

adminRouter.get('/users', async (_req, res) => {
  const users = await User.find().select('name email role').sort({ name: 1 }).lean();
  res.json({ items: users.map((u) => ({ id: String(u._id), name: u.name, email: u.email, role: u.role })) });
});

adminRouter.patch('/users/:id/role', async (req, res) => {
  const { role } = z.object({ role: z.enum(ROLES) }).parse(req.body);
  const id = idParam(req.params.id);
  if (String(id) === String(req.auth!.user._id)) {
    throw new HttpError(400, 'You cannot change your own role (prevents locking out the last admin).');
  }
  const r = await User.updateOne({ _id: id }, { $set: { role } });
  if (r.matchedCount === 0) throw new HttpError(404, 'User not found');
  res.json({ ok: true });
});

adminRouter.get('/groups', async (_req, res) => {
  const groups = await Group.find().sort({ name: 1 }).lean();
  const users = await User.find({ _id: { $in: groups.flatMap((g) => g.memberIds) } }).select('name role').lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  res.json({
    items: groups.map((g) => ({
      id: String(g._id),
      name: g.name,
      members: g.memberIds
        .map((m) => byId.get(String(m)))
        .filter(Boolean)
        .map((u) => ({ id: String(u!._id), name: u!.name, role: u!.role })),
    })),
  });
});

adminRouter.post('/groups', async (req, res) => {
  const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
  if (await Group.exists({ name })) throw new HttpError(409, 'A group with that name already exists.');
  const g = await Group.create({ name, memberIds: [] });
  res.status(201).json({ id: String(g._id), name: g.name });
});

adminRouter.delete('/groups/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const r = await Group.deleteOne({ _id: id });
  if (r.deletedCount === 0) throw new HttpError(404, 'Group not found');
  // Remove the group's grants everywhere, so no stale grant can match a recreated id.
  await DocumentModel.updateMany({ 'grants.subjectId': id }, { $pull: { grants: { subjectType: 'group', subjectId: id } } });
  res.json({ ok: true });
});

adminRouter.post('/groups/:id/members', async (req, res) => {
  const id = idParam(req.params.id);
  const { userId } = z.object({ userId: z.string() }).parse(req.body);
  const uid = idParam(userId);
  if (!(await User.exists({ _id: uid }))) throw new HttpError(400, 'That user does not exist.');
  const r = await Group.updateOne({ _id: id }, { $addToSet: { memberIds: uid } });
  if (r.matchedCount === 0) throw new HttpError(404, 'Group not found');
  res.json({ ok: true });
});

adminRouter.delete('/groups/:id/members/:userId', async (req, res) => {
  const id = idParam(req.params.id);
  const uid = idParam(req.params.userId);
  const r = await Group.updateOne({ _id: id }, { $pull: { memberIds: uid } });
  if (r.matchedCount === 0) throw new HttpError(404, 'Group not found');
  res.json({ ok: true });
});

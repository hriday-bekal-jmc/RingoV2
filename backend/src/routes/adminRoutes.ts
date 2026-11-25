import { Router } from 'express';
import { requireAuth, requireAdmin, blockDelegatedDeletes } from '../middlewares/authMiddleware';
import { mutationLimiter } from '../middlewares/rateLimit';
import usersRouter from './admin/usersRouter';
import departmentsRouter from './admin/departmentsRouter';
import rolesRouter from './admin/rolesRouter';
import legacyRoutesRouter from './admin/legacyRoutesRouter';
import applicationsRouter from './admin/applicationsRouter';
import permissionsRouter from './admin/permissionsRouter';
import notificationsRouter from './admin/notificationsRouter';
import slotsRouter from './admin/slotsRouter';
import patternsRouter from './admin/patternsRouter';
import templatesRouter from './admin/templatesRouter';
import auditRouter from './admin/auditRouter';
import commuteRouter from './admin/commuteRouter';

const router = Router();

// Auth + rate limit applied once here; sub-routers carry no middleware.
router.use(requireAuth);
router.use(requireAdmin);
router.use(blockDelegatedDeletes);   // 管理者パネルアクセス: view + edit, no deletes
router.use(mutationLimiter);

router.use('/', usersRouter);
router.use('/', departmentsRouter);
router.use('/', rolesRouter);
router.use('/', commuteRouter);
router.use('/', legacyRoutesRouter);
router.use('/', applicationsRouter);
router.use('/', permissionsRouter);
router.use('/', notificationsRouter);
router.use('/', slotsRouter);
router.use('/', patternsRouter);
router.use('/', templatesRouter);
router.use('/', auditRouter);

export default router;

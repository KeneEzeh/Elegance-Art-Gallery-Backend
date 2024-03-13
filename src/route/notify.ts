import express from 'express';
import { getNotificationForUser } from '../controller/auctionController';
import { getNotifications } from '../controller/notify';

const router = express.Router()


router.get('/notify-user/:role',getNotifications);
router.get('/notify-artist',);

export default router;
import {Request, Response, NextFunction} from 'express';
import { NotifyInstance } from '../model/notify';


export const getNotifications = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const {role} = req.params as unknown as { [key: string]: string };
        console.log(req.params)
        const notifications = await NotifyInstance.findAndCountAll({
            where:{recipient:role},
            order: [
                ['createdAt', 'DESC'],
            ],
        })
        if(!notifications){
            return res.status(404).json({error: "No Notification Found  "})
        }
        return res.status(200).json({
            message:"Notifications retrieved successfully",
            notifications:notifications.rows
        })
    } catch (error) {
        console.log(error)
    }
}
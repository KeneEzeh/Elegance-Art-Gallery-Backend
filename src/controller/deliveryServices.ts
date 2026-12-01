import { Request, Response } from 'express';
import { Op } from "sequelize";
import { v4 as uuidv4 } from "uuid";
import { UserInstance } from '../model/userModel';
import ArtistInstance from '../model/artistModel';
import { OrderInstance } from "../model/orderModel";
import { ShippingAddressInstance } from "../model/shippingAddressModel";




// Endpoint to retrieve the address of a user by user ID
export const getUserAddresses = async (req: Request, res: Response) => {
  try {
    const userId = req.params.userId;

    // Find the user by ID
    const user = await UserInstance.findByPk(userId);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Extract and return the user's address
    const userAddress = {
      address: user.address,
      state: user.state,
      zipcode: user.zipcode,
    };

    res.json(userAddress);
    
  } catch (error) {
    console.error('Error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export const getArtistAddresses = async (req: Request, res: Response) => {
  try {
    const artistId = req.params.artistId;

    // Find the user by ID
    const artist = await ArtistInstance.findByPk(artistId) as unknown as { [key: string]: string };

    if (!artist) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Extract and return the user's address
    const artistAddress = {
      address: artist.address,
      state: artist.state,
      zipcode: artist.zipcode,
    };

    res.json(artistAddress);
    
  } catch (error) {
    console.error('Error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export const addAddressToUser = async (req: Request, res: Response) => {
  try {
    const userId = req.params.userId;
    console.log(req.body)
    const { address, state, zipcode } = req.body;
    // Validate the required fields
    if (!address || !state || !zipcode) {
      return res.status(400).json({ error: 'Incomplete address information provided.' });
    }

    // Find the user by ID
    const user = await UserInstance.findByPk(userId);

    if (!user) {
        return res.status(404).json({ error: 'User record not found' });
  
      
    }

    // Update the user's address
    user.address = address;
    user.state = state;
    user.zipcode = zipcode;

    // Save the changes to the database
    await user.save();

    return res.status(200).json({
      message: "User information added successfully",
      user: {
        id: user.id,
        firstname: user.firstname,
        surname: user.surname,
        address: user.address,
        state: user.state,
        zipcode: user.zipcode,
      }
    });
    


  } catch (error) {
    console.error('Error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export const addAddressToArtist = async (req: Request, res: Response) => {
  try {
    const artistId = req.params.artistId;
    console.log(req.body)
    const { address, state, zipcode } = req.body;
    // Validate the required fields
    if (!address || !state || !zipcode) {
      return res.status(400).json({ error: 'Incomplete address information provided.' });
    }

    // Find the user by ID
    const artist = await ArtistInstance.findByPk(artistId)

    if (!artist) {
    
        return res.status(404).json({ error: 'No record found' });
      
    }

    await artist.update({
      address,
      state,
      zipcode: Number(zipcode),
    });

    return res.status(200).json({
      message: "Artist information added successfully",
      user: {
        id: artist.dataValues.id,
        firstname: artist.dataValues.firstname,
        surname: artist.dataValues.surname,
        address: artist.dataValues.address,
        state: artist.dataValues.state,
        zipcode: artist.dataValues.zipcode,
      }
    });
    


  } catch (error) {
    console.error('Error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

const getAuthUserId = (req: Request) => (req.user as { id: string }).id;

export const listShippingAddresses = async (req: Request, res: Response) => {
  try {
    const userId = getAuthUserId(req);
    const addresses = await ShippingAddressInstance.findAll({
      where: { userId },
      order: [
        ["isDefault", "DESC"],
        ["createdAt", "DESC"],
      ],
    });
    return res.status(200).json({ addresses });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
};

export const addShippingAddress = async (req: Request, res: Response) => {
  try {
    const userId = getAuthUserId(req);
    const { address, state, zipcode, isDefault } = req.body as {
      address?: string;
      state?: string;
      zipcode?: string;
      isDefault?: boolean;
    };

    if (!address?.trim() || !state?.trim() || !zipcode?.toString().trim()) {
      return res.status(400).json({ error: "Incomplete address information provided." });
    }

    const count = await ShippingAddressInstance.count({ where: { userId } });
    const makeDefault = count === 0 || Boolean(isDefault);
    if (makeDefault) {
      await ShippingAddressInstance.update({ isDefault: false }, { where: { userId } });
    }

    const created = await ShippingAddressInstance.create({
      id: uuidv4(),
      userId,
      address: address.trim(),
      state: state.trim(),
      zipcode: String(zipcode).trim(),
      isDefault: makeDefault,
    });

    return res.status(201).json({
      message: "Address saved",
      address: created,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
};

export const attachCheckoutShipping = async (req: Request, res: Response) => {
  try {
    const userId = getAuthUserId(req);
    const { artworkId, addressId, address, state, zipcode, saveToBook } = req.body as {
      artworkId?: string;
      addressId?: string;
      address?: string;
      state?: string;
      zipcode?: string;
      saveToBook?: boolean;
    };

    if (!artworkId) {
      return res.status(400).json({ error: "Missing artwork" });
    }

    let order = await OrderInstance.findOne({
      where: {
        userId,
        artworkId,
        isPaid: true,
        [Op.or]: [{ shippingAddress: null }, { shippingAddress: "" }],
      },
      order: [["createdAt", "DESC"]],
    });

    if (!order) {
      order = await OrderInstance.findOne({
        where: { userId, artworkId, isPaid: true },
        order: [["createdAt", "DESC"]],
      });
    }

    if (!order) {
      return res.status(404).json({ error: "No paid order found for this artwork" });
    }

    let snapshotAddress = address?.trim() ?? "";
    let snapshotState = state?.trim() ?? "";
    let snapshotZip = zipcode != null ? String(zipcode).trim() : "";
    let shippingAddressId: string | null = null;

    if (addressId) {
      const bookEntry = await ShippingAddressInstance.findOne({ where: { id: addressId, userId } });
      if (!bookEntry) {
        return res.status(404).json({ error: "Saved address not found" });
      }
      snapshotAddress = bookEntry.dataValues.address;
      snapshotState = bookEntry.dataValues.state;
      snapshotZip = bookEntry.dataValues.zipcode;
      shippingAddressId = bookEntry.dataValues.id;
    } else if (saveToBook) {
      if (!snapshotAddress || !snapshotState || !snapshotZip) {
        return res.status(400).json({ error: "Incomplete address information provided." });
      }
      const count = await ShippingAddressInstance.count({ where: { userId } });
      const created = await ShippingAddressInstance.create({
        id: uuidv4(),
        userId,
        address: snapshotAddress,
        state: snapshotState,
        zipcode: snapshotZip,
        isDefault: count === 0,
      });
      shippingAddressId = created.dataValues.id;
    }

    if (!snapshotAddress || !snapshotState || !snapshotZip) {
      return res.status(400).json({ error: "Incomplete address information provided." });
    }

    await order.update({
      shippingAddressId,
      shippingAddress: snapshotAddress,
      shippingState: snapshotState,
      shippingZipcode: snapshotZip,
    });

    return res.status(200).json({
      message: "Shipping address saved for this order",
      order,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
};
import { DataTypes, Model } from "sequelize";
import db from "../db/index";

export interface ShippingAddressAttributes {
	id: string;
	userId: string;
	address: string;
	state: string;
	zipcode: string;
	isDefault: boolean;
}

export class ShippingAddressInstance extends Model<ShippingAddressAttributes> {}

ShippingAddressInstance.init(
	{
		id: {
			type: DataTypes.UUID,
			primaryKey: true,
			allowNull: false,
		},
		userId: {
			type: DataTypes.STRING,
			allowNull: false,
		},
		address: {
			type: DataTypes.STRING,
			allowNull: false,
		},
		state: {
			type: DataTypes.STRING,
			allowNull: false,
		},
		zipcode: {
			type: DataTypes.STRING,
			allowNull: false,
		},
		isDefault: {
			type: DataTypes.BOOLEAN,
			allowNull: false,
			defaultValue: false,
		},
	},
	{ sequelize: db, tableName: "shipping_addresses" }
);

export default ShippingAddressInstance;

const mongoose = require("mongoose");
require("dotenv").config();

const uri =
  process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/canteen_management";

async function run() {
  await mongoose.connect(uri);
  const coll = mongoose.connection.db.collection("rechargepayments");

  try {
    await coll.dropIndex("razorpayOrderId_1");
    console.log("Dropped index razorpayOrderId_1");
  } catch (error) {
    console.log("Index drop note:", error.message);
  }

  await coll.createIndex(
    { razorpayOrderId: 1 },
    {
      unique: true,
      name: "razorpayOrderId_1",
      partialFilterExpression: { razorpayOrderId: { $type: "string" } }
    }
  );
  console.log("Created partial unique index razorpayOrderId_1");

  const result = await coll.updateMany(
    { razorpayOrderId: null },
    { $unset: { razorpayOrderId: "" } }
  );
  console.log("Removed null razorpayOrderId field:", result.modifiedCount);

  await mongoose.disconnect();
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});

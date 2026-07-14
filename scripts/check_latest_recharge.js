const mongoose = require("mongoose");
require("dotenv").config();

const uri =
  process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/canteen_management";

async function run() {
  await mongoose.connect(uri);
  const coll = mongoose.connection.db.collection("rechargepayments");
  const latest = await coll.find({}).sort({ createdAt: -1 }).limit(1).next();

  if (!latest) {
    console.log("No recharge payments found.");
    await mongoose.disconnect();
    return;
  }

  console.log("Latest recharge record:");
  console.log({
    id: String(latest._id),
    status: latest.status,
    paymentLinkId: latest.paymentLinkId,
    paymentLinkUrl: latest.paymentLinkUrl,
    amount: latest.amount,
    credited: latest.credited,
    createdAt: latest.createdAt
  });

  // Attempt verification through the API.
  const response = await fetch("http://localhost:4000/payments/qr/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paymentRecordId: String(latest._id) })
  });
  const payload = await response.json().catch(() => ({}));

  console.log("\nVerify response:");
  console.log({ status: response.status, payload });

  await mongoose.disconnect();
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});

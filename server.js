require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const path = require("path");
const crypto = require("crypto");
const Razorpay = require("razorpay");

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const razorpayKeyId = String(process.env.RAZORPAY_KEY_ID || "").trim();
const razorpayKeySecret = String(process.env.RAZORPAY_KEY_SECRET || "").trim();
const razorpayClient =
  razorpayKeyId && razorpayKeySecret
    ? new Razorpay({ key_id: razorpayKeyId, key_secret: razorpayKeySecret })
    : null;

const foodSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    isActive: { type: Boolean, default: true }
  },
  { timestamps: true }
);

const studentSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    username: { type: String, required: true, unique: true, trim: true },
    password: { type: String, required: true },
    rfid_uid: { type: String, required: true, unique: true, trim: true },
    phone: { type: String, required: true, unique: true, trim: true },
    dob: { type: Date },
    balance: { type: Number, default: 0, min: 0 }
  },
  { timestamps: true }
);

const transactionSchema = new mongoose.Schema(
  {
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
    studentName: { type: String, required: true },
    username: { type: String, required: true },
    rfid_uid: { type: String, required: true },
    items: [
      {
        foodId: { type: mongoose.Schema.Types.ObjectId, ref: "Food", required: true },
        name: { type: String, required: true },
        price: { type: Number, required: true },
        qty: { type: Number, required: true },
        lineTotal: { type: Number, required: true }
      }
    ],
    totalAmount: { type: Number, required: true },
    status: {
      type: String,
      enum: [
        "success",
        "failed_insufficient_balance",
        "manual_deduct",
        "recharge_success",
        "recharge_failed"
      ],
      required: true
    },
    message: { type: String, default: "" },
    remainingBalance: { type: Number, required: true },
    source: { type: String, default: "rfid_scan" },
    paymentReference: { type: String, default: "" }
  },
  { timestamps: true }
);

const rechargePaymentSchema = new mongoose.Schema(
  {
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
    studentName: { type: String, required: true },
    username: { type: String, required: true },
    rfid_uid: { type: String, required: true },
    phone: { type: String, required: true },
    amount: { type: Number, required: true, min: 1 },
    currency: { type: String, default: "INR" },
    gateway: { type: String, default: "razorpay" },
    razorpayOrderId: {
      type: String,
      default: undefined,
      index: true,
      unique: true,
      partialFilterExpression: { razorpayOrderId: { $type: "string" } }
    },
    razorpayPaymentId: { type: String, default: "" },
    razorpaySignature: { type: String, default: "" },
    paymentLinkId: { type: String, default: "", index: true, sparse: true },
    paymentLinkUrl: { type: String, default: "" },
    status: {
      type: String,
      enum: ["created", "paid", "failed"],
      default: "created"
    },
    transactionId: { type: String, default: "" },
    credited: { type: Boolean, default: false },
    creditedAt: { type: Date },
    failureReason: { type: String, default: "" }
  },
  { timestamps: true }
);

const pendingOrderSchema = new mongoose.Schema(
  {
    items: [
      {
        foodId: { type: mongoose.Schema.Types.ObjectId, ref: "Food", required: true },
        name: { type: String, required: true },
        price: { type: Number, required: true },
        qty: { type: Number, required: true },
        lineTotal: { type: Number, required: true }
      }
    ],
    totalAmount: { type: Number, required: true },
    status: {
      type: String,
      enum: ["pending", "cancelled", "timeout", "paid"],
      default: "pending"
    },
    expiresAt: { type: Date, required: true },
    cancelReason: { type: String, default: "" },
    paidAt: { type: Date },
    cancelledAt: { type: Date },
    paymentStudentId: { type: mongoose.Schema.Types.ObjectId, ref: "Student" },
    paymentUID: { type: String }
  },
  { timestamps: true }
);

const adminAccountSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, trim: true },
    username: { type: String, required: true, unique: true, trim: true },
    password: { type: String, required: true },
    phone: { type: String, default: "", trim: true },
    name: { type: String, default: "Canteen Admin" },
    balance: { type: Number, default: 0, min: 0 },
    totalReceived: { type: Number, default: 0, min: 0 }
  },
  { timestamps: true }
);

const Food = mongoose.models.Food || mongoose.model("Food", foodSchema);
const Student = mongoose.models.Student || mongoose.model("Student", studentSchema);
const Transaction =
  mongoose.models.Transaction || mongoose.model("Transaction", transactionSchema);
const PendingOrder =
  mongoose.models.PendingOrder || mongoose.model("PendingOrder", pendingOrderSchema);
const RechargePayment =
  mongoose.models.RechargePayment ||
  mongoose.model("RechargePayment", rechargePaymentSchema);
const AdminAccount =
  mongoose.models.AdminAccount || mongoose.model("AdminAccount", adminAccountSchema);

const OTP_TTL_MS = 5 * 60 * 1000;
const otpStore = new Map();
let latestRfidScan = {
  uid: "",
  scannedAt: null,
  source: ""
};
const adminDefaults = {
  username: String(process.env.ADMIN_USERNAME || "admin").trim() || "admin",
  password: String(process.env.ADMIN_PASSWORD || "admin123"),
  phone: normalizePhone(process.env.ADMIN_PHONE || "")
};

function normalizePhone(raw) {
  const clean = String(raw || "").replace(/\D/g, "");
  return clean.length >= 10 ? clean.slice(-10) : clean;
}

function parseDob(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  return parsed;
}

function createOtpCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function setOtpRecord(key, otp) {
  otpStore.set(key, {
    otp,
    expiresAt: Date.now() + OTP_TTL_MS
  });
}

function validateOtpRecord(key, otp) {
  const record = otpStore.get(key);
  if (!record) {
    return { valid: false, reason: "No OTP request found for this account." };
  }

  if (Date.now() > record.expiresAt) {
    otpStore.delete(key);
    return { valid: false, reason: "OTP expired. Request a new OTP." };
  }

  if (record.otp !== String(otp || "").trim()) {
    return { valid: false, reason: "Invalid OTP code." };
  }

  otpStore.delete(key);
  return { valid: true };
}

function formatSmsMessage({
  receiptNo,
  orderId,
  customerName,
  items,
  subtotal,
  gst,
  discount,
  grandTotal,
  transactionId,
  paymentMethod,
  timestamp
}) {
  const createdAt = timestamp || new Date();
  const date = createdAt.toLocaleDateString("en-IN");
  const time = createdAt.toLocaleTimeString("en-IN");
  const itemLines = (items || []).map((item) => {
    const name = String(item.name || "Item").slice(0, 12).padEnd(12, " ");
    const qty = String(item.qty || 0).padStart(3, " ");
    const amount = String(item.lineTotal || 0).padStart(6, " ");
    return `${name} ${qty} ${amount}`;
  });

  return [
    "--------------------------------",
    "        FOODIES CAFE",
    "    Pune, Maharashtra",
    "   Contact: xxxxxxxxxx",
    "--------------------------------",
    `Receipt No : ${receiptNo}`,
    `Order ID   : ${orderId}`,
    `Date       : ${date}`,
    `Time       : ${time}`,
    `Payment    : ${paymentMethod || "RFID Wallet"}`,
    "--------------------------------",
    `Customer   : ${customerName}`,
    "--------------------------------",
    "Item         Qty Amount",
    ...itemLines,
    "--------------------------------",
    `Subtotal               Rs${subtotal}`,
    `GST                    Rs${gst}`,
    `Discount              -Rs${discount}`,
    "--------------------------------",
    `Grand Total            Rs${grandTotal}`,
    "--------------------------------",
    "Status : PAID",
    `Txn ID : ${transactionId}`,
    "--------------------------------",
    "   Thank You Visit Again!",
    "--------------------------------"
  ].join("\n");
}

async function sendSmsViaGsm(phone, message) {
  const response = {
    provider: "SIM800L",
    reference: `SMS-${Date.now()}`,
    phone,
    accepted: true,
    message
  };

  console.log("[GSM SMS]", response);
  return response;
}

async function getActivePendingOrder() {
  const order = await PendingOrder.findOne({ status: "pending" }).sort({ createdAt: -1 });
  if (!order) return null;

  if (new Date() > order.expiresAt) {
    order.status = "timeout";
    await order.save();
    return null;
  }

  return order;
}

async function getOrCreateAdminAccount() {
  const account = await AdminAccount.findOneAndUpdate(
    { key: "main" },
    {
      $setOnInsert: {
        key: "main",
        name: "Canteen Admin",
        username: adminDefaults.username,
        password: adminDefaults.password,
        phone: adminDefaults.phone,
        balance: 0,
        totalReceived: 0
      }
    },
    { new: true, upsert: true }
  );

  const missingFields = {};
  if (!account.username) missingFields.username = adminDefaults.username;
  if (!account.password) missingFields.password = adminDefaults.password;
  if (!account.phone) missingFields.phone = adminDefaults.phone;

  if (Object.keys(missingFields).length > 0) {
    Object.assign(account, missingFields);
    await account.save();
  }

  return account;
}

async function seedDefaults() {
  const foodCount = await Food.countDocuments();
  if (foodCount === 0) {
    await Food.insertMany([
      { name: "Veg Sandwich", price: 45 },
      { name: "Masala Dosa", price: 60 },
      { name: "Lemon Juice", price: 25 }
    ]);
  }

  const studentCount = await Student.countDocuments();
  if (studentCount === 0) {
    await Student.insertMany([
      {
        name: "Parth Jagtap",
        username: "student",
        password: "student123",
        rfid_uid: "04A1B2C3D4",
        phone: "9876543210",
        dob: new Date("2004-05-15"),
        balance: 900
      },
      {
        name: "Riya Patil",
        username: "riya",
        password: "riya123",
        rfid_uid: "04E5F6G7H8",
        phone: "9123456780",
        dob: new Date("2005-01-09"),
        balance: 320
      }
    ]);
  }

  await getOrCreateAdminAccount();
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "canteen-management", time: new Date().toISOString() });
});

app.get("/food", async (_req, res, next) => {
  try {
    const food = await Food.find({ isActive: true }).sort({ createdAt: 1 });
    res.json({ food });
  } catch (error) {
    next(error);
  }
});

app.post("/food", async (req, res, next) => {
  try {
    const name = String(req.body.name || "").trim();
    const price = Number(req.body.price);
    if (!name || !Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ message: "Name and valid price are required." });
    }

    const created = await Food.create({ name, price });
    res.status(201).json({ message: "Food item added.", item: created });
  } catch (error) {
    next(error);
  }
});

app.put("/food/:id", async (req, res, next) => {
  try {
    const update = {};
    if (typeof req.body.name !== "undefined") {
      const cleanName = String(req.body.name).trim();
      if (!cleanName) {
        return res.status(400).json({ message: "Food name cannot be empty." });
      }
      update.name = cleanName;
    }

    if (typeof req.body.price !== "undefined") {
      const price = Number(req.body.price);
      if (!Number.isFinite(price) || price <= 0) {
        return res.status(400).json({ message: "Price must be greater than zero." });
      }
      update.price = price;
    }

    const item = await Food.findOneAndUpdate(
      { _id: req.params.id, isActive: true },
      update,
      { new: true }
    );

    if (!item) return res.status(404).json({ message: "Food item not found." });
    res.json({ message: "Food item updated.", item });
  } catch (error) {
    next(error);
  }
});

app.delete("/food/:id", async (req, res, next) => {
  try {
    const item = await Food.findOneAndUpdate(
      { _id: req.params.id, isActive: true },
      { isActive: false },
      { new: true }
    );

    if (!item) return res.status(404).json({ message: "Food item not found." });
    res.json({ message: "Food item deleted." });
  } catch (error) {
    next(error);
  }
});

app.get("/students", async (_req, res, next) => {
  try {
    const students = await Student.find({}, "name username rfid_uid phone dob balance").sort({
      name: 1
    });
    res.json({ students });
  } catch (error) {
    next(error);
  }
});

app.post("/students/remove", async (req, res, next) => {
  try {
    const name = String(req.body.name || "").trim();
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    if (!name || !username || !password) {
      return res.status(400).json({ message: "name, username and password are required." });
    }

    const student = await Student.findOne({
      name: new RegExp(`^${name}$`, "i"),
      username
    });

    if (!student) {
      return res.status(404).json({ message: "Student not found." });
    }

    if (student.password !== password) {
      return res.status(401).json({ message: "Incorrect password. Cannot remove student." });
    }

    await Student.deleteOne({ _id: student._id });
    res.json({ message: "Student removed successfully." });
  } catch (error) {
    next(error);
  }
});

app.get("/admin/account", async (_req, res, next) => {
  try {
    const account = await getOrCreateAdminAccount();
    res.json({
      account: {
        id: account._id,
        name: account.name,
        balance: account.balance,
        totalReceived: account.totalReceived
      }
    });
  } catch (error) {
    next(error);
  }
});

app.post("/students", async (req, res, next) => {
  try {
    const name = String(req.body.name || "").trim();
    const username = String(req.body.username || "").trim().toLowerCase();
    const password = String(req.body.password || "").trim();
    const rfid_uid = String(req.body.rfid_uid || "").trim().toUpperCase();
    const phone = normalizePhone(req.body.phone);
    const dob = parseDob(req.body.dob);
    const balance = Number(req.body.balance || 0);

    if (!name || !username || !password || !rfid_uid || !phone) {
      return res.status(400).json({
        message: "name, username, password, rfid_uid and phone are required."
      });
    }

    if (!Number.isFinite(balance) || balance < 0) {
      return res.status(400).json({ message: "balance must be a valid number >= 0." });
    }

    if (typeof dob === "undefined") {
      return res.status(400).json({ message: "dob must be a valid date (YYYY-MM-DD)." });
    }

    const existing = await Student.findOne({
      $or: [{ username }, { rfid_uid }, { phone }]
    });

    if (existing) {
      if (existing.username === username) {
        return res.status(409).json({ message: "Username already exists." });
      }
      if (existing.rfid_uid === rfid_uid) {
        return res.status(409).json({ message: "RFID UID already registered." });
      }
      if (existing.phone === phone) {
        return res.status(409).json({ message: "Phone number already registered." });
      }
    }

    const student = await Student.create({
      name,
      username,
      password,
      rfid_uid,
      phone,
      dob,
      balance
    });

    res.status(201).json({
      message: "Student registered successfully.",
      student: {
        id: student._id,
        name: student.name,
        username: student.username,
        rfid_uid: student.rfid_uid,
        phone: student.phone,
        dob: student.dob,
        balance: student.balance
      }
    });
  } catch (error) {
    next(error);
  }
});

app.post("/auth/login", async (req, res, next) => {
  try {
    const role = String(req.body.role || "").trim().toLowerCase();
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    if (!role || !username || !password) {
      return res.status(400).json({ message: "role, username and password are required." });
    }

    if (role === "admin") {
      const adminAccount = await getOrCreateAdminAccount();

      if (username !== adminAccount.username || password !== adminAccount.password) {
        return res.status(401).json({ message: "Invalid admin credentials." });
      }

      return res.json({
        role: "admin",
        admin: {
          id: adminAccount._id,
          name: adminAccount.name,
          username: adminAccount.username,
          balance: adminAccount.balance,
          totalReceived: adminAccount.totalReceived
        }
      });
    }

    if (role === "student") {
      const student = await Student.findOne({ username, password });

      if (!student) {
        return res.status(401).json({ message: "Invalid student credentials." });
      }

      return res.json({
        role: "student",
        student: {
          id: student._id,
          name: student.name,
          username: student.username,
          rfid_uid: student.rfid_uid,
          phone: student.phone,
          dob: student.dob,
          balance: student.balance
        }
      });
    }

    return res.status(400).json({ message: "Unsupported role. Use admin or student." });
  } catch (error) {
    next(error);
  }
});

app.post("/auth/password/otp/request", async (req, res, next) => {
  try {
    const role = String(req.body.role || "").trim().toLowerCase();
    const username = String(req.body.username || "").trim();

    if (!role || !username) {
      return res.status(400).json({ message: "role and username are required." });
    }

    if (role === "admin") {
      const adminAccount = await getOrCreateAdminAccount();

      if (username !== adminAccount.username) {
        return res.status(404).json({ message: "Admin account not found." });
      }

      const adminPhone = normalizePhone(adminAccount.phone || adminDefaults.phone);
      if (!adminPhone) {
        return res.status(400).json({
          message: "Admin phone is not configured. Set ADMIN_PHONE in .env."
        });
      }

      const otp = createOtpCode();
      const otpKey = `admin:${adminAccount.username}`;
      setOtpRecord(otpKey, otp);

      await sendSmsViaGsm(
        adminPhone,
        `Canteen OTP for password reset: ${otp}. Valid for 5 minutes.`
      );

      return res.json({ message: "OTP sent to registered admin phone." });
    }

    if (role === "student") {
      const student = await Student.findOne({ username });
      if (!student) {
        return res.status(404).json({ message: "Student account not found." });
      }

      const otp = createOtpCode();
      const otpKey = `student:${student.username}`;
      setOtpRecord(otpKey, otp);

      await sendSmsViaGsm(
        student.phone,
        `Canteen OTP for password reset: ${otp}. Valid for 5 minutes.`
      );

      return res.json({
        message: "OTP sent to registered phone.",
        phoneLast4: student.phone.slice(-4)
      });
    }

    return res.status(400).json({ message: "Unsupported role. Use admin or student." });
  } catch (error) {
    next(error);
  }
});

app.post("/auth/password/otp/reset", async (req, res, next) => {
  try {
    const role = String(req.body.role || "").trim().toLowerCase();
    const username = String(req.body.username || "").trim();
    const otp = String(req.body.otp || "").trim();
    const newPassword = String(req.body.newPassword || "").trim();

    if (!role || !username || !otp || !newPassword) {
      return res.status(400).json({
        message: "role, username, otp and newPassword are required."
      });
    }

    if (newPassword.length < 4) {
      return res
        .status(400)
        .json({ message: "New password must be at least 4 characters." });
    }

    if (role === "admin") {
      const adminAccount = await getOrCreateAdminAccount();

      if (username !== adminAccount.username) {
        return res.status(404).json({ message: "Admin account not found." });
      }

      const otpCheck = validateOtpRecord(`admin:${adminAccount.username}`, otp);
      if (!otpCheck.valid) {
        return res.status(400).json({ message: otpCheck.reason });
      }

      adminAccount.password = newPassword;
      await adminAccount.save();
      return res.json({ message: "Admin password reset successful." });
    }

    if (role === "student") {
      const student = await Student.findOne({ username });
      if (!student) {
        return res.status(404).json({ message: "Student account not found." });
      }

      const otpCheck = validateOtpRecord(`student:${student.username}`, otp);
      if (!otpCheck.valid) {
        return res.status(400).json({ message: otpCheck.reason });
      }

      student.password = newPassword;
      await student.save();

      return res.json({ message: "Password reset successful. You can login now." });
    }

    return res.status(400).json({ message: "Unsupported role. Use admin or student." });
  } catch (error) {
    next(error);
  }
});

app.post("/students/login", async (req, res, next) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");
    const student = await Student.findOne({ username, password });

    if (!student) {
      return res.status(401).json({ message: "Invalid student credentials." });
    }

    res.json({
      student: {
        id: student._id,
        name: student.name,
        username: student.username,
        rfid_uid: student.rfid_uid,
        phone: student.phone,
        dob: student.dob,
        balance: student.balance
      }
    });
  } catch (error) {
    next(error);
  }
});

app.get("/transactions", async (req, res, next) => {
  try {
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const transactions = await Transaction.find({})
      .sort({ createdAt: -1 })
      .limit(limit);
    res.json({ transactions });
  } catch (error) {
    next(error);
  }
});

app.post("/payments/order", async (req, res, next) => {
  try {
    if (!razorpayClient) {
      return res.status(503).json({
        message:
          "Payment gateway is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET."
      });
    }

    const studentId = String(req.body.studentId || "").trim();
    const amount = Number(req.body.amount);

    if (!studentId || !Number.isFinite(amount) || amount < 1) {
      return res
        .status(400)
        .json({ message: "studentId and amount (>= 1) are required." });
    }

    if (amount > 50000) {
      return res
        .status(400)
        .json({ message: "Recharge amount too high. Maximum is Rs 50,000." });
    }

    const student = await Student.findById(studentId);
    if (!student) {
      return res.status(404).json({ message: "Student not found." });
    }

    const amountPaise = Math.round(amount * 100);
    const receipt = `recharge_${Date.now()}_${student._id.toString().slice(-6)}`;

    const order = await razorpayClient.orders.create({
      amount: amountPaise,
      currency: "INR",
      receipt,
      notes: {
        studentId: String(student._id),
        username: student.username
      }
    });

    const paymentRecord = await RechargePayment.create({
      studentId: student._id,
      studentName: student.name,
      username: student.username,
      rfid_uid: student.rfid_uid,
      phone: student.phone,
      amount: amount,
      currency: "INR",
      gateway: "razorpay",
      razorpayOrderId: order.id,
      status: "created"
    });

    res.status(201).json({
      message: "Payment order created.",
      keyId: razorpayKeyId,
      order,
      paymentRecordId: paymentRecord._id,
      student: {
        id: student._id,
        name: student.name,
        username: student.username,
        phone: student.phone,
        balance: student.balance
      }
    });
  } catch (error) {
    next(error);
  }
});

app.post("/payments/qr/create", async (req, res, next) => {
  try {
    if (!razorpayClient) {
      return res.status(503).json({
        message:
          "Payment gateway is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET."
      });
    }

    const studentId = String(req.body.studentId || "").trim();
    const amount = Number(req.body.amount);

    if (!studentId || !Number.isFinite(amount) || amount < 1) {
      return res
        .status(400)
        .json({ message: "studentId and amount (>= 1) are required." });
    }

    if (amount > 50000) {
      return res
        .status(400)
        .json({ message: "Recharge amount too high. Maximum is Rs 50,000." });
    }

    const student = await Student.findById(studentId);
    if (!student) {
      return res.status(404).json({ message: "Student not found." });
    }

    const amountPaise = Math.round(amount * 100);

    const paymentLink = await razorpayClient.paymentLink.create({
      amount: amountPaise,
      currency: "INR",
      accept_partial: false,
      description: `Wallet recharge for ${student.username}`,
      customer: {
        name: student.name,
        contact: student.phone
      },
      notify: {
        sms: true,
        email: false
      },
      reminder_enable: true,
      notes: {
        studentId: String(student._id),
        username: student.username
      }
    });

    const paymentRecord = await RechargePayment.create({
      studentId: student._id,
      studentName: student.name,
      username: student.username,
      rfid_uid: student.rfid_uid,
      phone: student.phone,
      amount,
      currency: "INR",
      gateway: "razorpay",
      paymentLinkId: paymentLink.id,
      paymentLinkUrl: String(paymentLink.short_url || ""),
      status: "created"
    });

    res.status(201).json({
      message: "QR payment link created.",
      paymentRecordId: paymentRecord._id,
      paymentLinkId: paymentLink.id,
      paymentLinkUrl: paymentLink.short_url || "",
      amount,
      student: {
        id: student._id,
        name: student.name,
        username: student.username,
        phone: student.phone,
        balance: student.balance
      }
    });
  } catch (error) {
    if (error && error.code === 11000) {
      const duplicateLinkId = error.keyValue && error.keyValue.paymentLinkId;
      const duplicateOrderId = error.keyValue && error.keyValue.razorpayOrderId;
      const duplicateQuery = {};
      if (duplicateLinkId) duplicateQuery.paymentLinkId = duplicateLinkId;
      if (duplicateOrderId) duplicateQuery.razorpayOrderId = duplicateOrderId;

      const existing = Object.keys(duplicateQuery).length
        ? await RechargePayment.findOne(duplicateQuery)
        : null;

      if (existing) {
        const student = await Student.findById(existing.studentId);
        return res.status(200).json({
          message: "QR payment link already created.",
          paymentRecordId: existing._id,
          paymentLinkId: existing.paymentLinkId,
          paymentLinkUrl: existing.paymentLinkUrl || "",
          amount: existing.amount,
          student: student
            ? {
                id: student._id,
                name: student.name,
                username: student.username,
                phone: student.phone,
                balance: student.balance
              }
            : null
        });
      }
    }
    next(error);
  }
});

app.post("/payments/qr/verify", async (req, res, next) => {
  try {
    if (!razorpayClient) {
      return res.status(503).json({
        message:
          "Payment gateway is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET."
      });
    }

    const paymentRecordId = String(req.body.paymentRecordId || "").trim();
    if (!paymentRecordId) {
      return res.status(400).json({ message: "paymentRecordId is required." });
    }

    const payment = await RechargePayment.findById(paymentRecordId);
    if (!payment) {
      return res.status(404).json({ message: "Recharge payment record not found." });
    }

    if (payment.credited) {
      const student = await Student.findById(payment.studentId);
      return res.json({
        message: "Recharge already credited.",
        amountCredited: payment.amount,
        newBalance: student ? student.balance : null,
        credited: true
      });
    }

    if (!payment.paymentLinkId) {
      return res.status(400).json({ message: "This record does not have a QR payment link." });
    }

    const link = await razorpayClient.paymentLink.fetch(payment.paymentLinkId);
    const linkStatus = String(link.status || "").toLowerCase();

    if (linkStatus !== "paid") {
      return res.status(202).json({
        message: "Payment is still pending.",
        status: linkStatus || "pending",
        credited: false
      });
    }

    const existingRechargeTx = await Transaction.findOne({
      source: "wallet_recharge",
      paymentReference: payment.paymentLinkId
    });

    if (existingRechargeTx) {
      payment.status = "paid";
      payment.credited = true;
      payment.creditedAt = payment.creditedAt || new Date();
      payment.failureReason = "";
      await payment.save();

      const student = await Student.findById(payment.studentId);
      return res.json({
        message: "Recharge already processed.",
        amountCredited: payment.amount,
        newBalance: student ? student.balance : null,
        transaction: existingRechargeTx,
        credited: true
      });
    }

    const student = await Student.findById(payment.studentId);
    if (!student) {
      payment.status = "failed";
      payment.failureReason = "Student not found during QR verification";
      await payment.save();
      return res.status(404).json({ message: "Student not found." });
    }

    student.balance += payment.amount;
    await student.save();

    const rechargeTx = await Transaction.create({
      studentId: student._id,
      studentName: student.name,
      username: student.username,
      rfid_uid: student.rfid_uid,
      items: [],
      totalAmount: payment.amount,
      status: "recharge_success",
      message: "Wallet recharge via Razorpay QR",
      remainingBalance: student.balance,
      source: "wallet_recharge",
      paymentReference: payment.paymentLinkId
    });

    payment.status = "paid";
    payment.credited = true;
    payment.creditedAt = new Date();
    payment.transactionId = String(rechargeTx._id);
    payment.failureReason = "";
    await payment.save();

    res.json({
      message: "Recharge successful and wallet credited.",
      amountCredited: payment.amount,
      newBalance: student.balance,
      student: {
        id: student._id,
        name: student.name,
        username: student.username,
        phone: student.phone,
        balance: student.balance
      },
      transaction: rechargeTx,
      credited: true
    });
  } catch (error) {
    next(error);
  }
});

app.post("/payments/verify", async (req, res, next) => {
  try {
    if (!razorpayClient || !razorpayKeySecret) {
      return res.status(503).json({
        message:
          "Payment gateway is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET."
      });
    }

    const paymentRecordId = String(req.body.paymentRecordId || "").trim();
    const razorpayOrderId = String(req.body.razorpay_order_id || "").trim();
    const razorpayPaymentId = String(req.body.razorpay_payment_id || "").trim();
    const razorpaySignature = String(req.body.razorpay_signature || "").trim();

    if (!paymentRecordId || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return res.status(400).json({
        message:
          "paymentRecordId, razorpay_order_id, razorpay_payment_id and razorpay_signature are required."
      });
    }

    const payment = await RechargePayment.findById(paymentRecordId);
    if (!payment) {
      return res.status(404).json({ message: "Recharge payment record not found." });
    }

    if (payment.razorpayOrderId !== razorpayOrderId) {
      return res.status(400).json({ message: "Order ID mismatch." });
    }

    if (payment.credited) {
      const student = await Student.findById(payment.studentId);
      return res.json({
        message: "Recharge already credited.",
        amountCredited: payment.amount,
        newBalance: student ? student.balance : null,
        credited: true
      });
    }

    const expectedSignature = crypto
      .createHmac("sha256", razorpayKeySecret)
      .update(`${razorpayOrderId}|${razorpayPaymentId}`)
      .digest("hex");

    if (expectedSignature !== razorpaySignature) {
      payment.status = "failed";
      payment.razorpayPaymentId = razorpayPaymentId;
      payment.razorpaySignature = razorpaySignature;
      payment.failureReason = "Signature verification failed";
      await payment.save();

      return res.status(400).json({ message: "Payment signature verification failed." });
    }

    const existingRechargeTx = await Transaction.findOne({
      source: "wallet_recharge",
      paymentReference: razorpayPaymentId
    });

    if (existingRechargeTx) {
      payment.status = "paid";
      payment.credited = true;
      payment.creditedAt = payment.creditedAt || new Date();
      payment.razorpayPaymentId = razorpayPaymentId;
      payment.razorpaySignature = razorpaySignature;
      await payment.save();

      const student = await Student.findById(payment.studentId);
      return res.json({
        message: "Recharge already processed.",
        amountCredited: payment.amount,
        newBalance: student ? student.balance : null,
        transaction: existingRechargeTx,
        credited: true
      });
    }

    const student = await Student.findById(payment.studentId);
    if (!student) {
      payment.status = "failed";
      payment.failureReason = "Student not found during verification";
      await payment.save();
      return res.status(404).json({ message: "Student not found." });
    }

    student.balance += payment.amount;
    await student.save();

    const rechargeTx = await Transaction.create({
      studentId: student._id,
      studentName: student.name,
      username: student.username,
      rfid_uid: student.rfid_uid,
      items: [],
      totalAmount: payment.amount,
      status: "recharge_success",
      message: "Wallet recharge via Razorpay",
      remainingBalance: student.balance,
      source: "wallet_recharge",
      paymentReference: razorpayPaymentId
    });

    payment.status = "paid";
    payment.credited = true;
    payment.creditedAt = new Date();
    payment.razorpayPaymentId = razorpayPaymentId;
    payment.razorpaySignature = razorpaySignature;
    payment.transactionId = String(rechargeTx._id);
    payment.failureReason = "";
    await payment.save();

    res.json({
      message: "Recharge successful and wallet credited.",
      amountCredited: payment.amount,
      newBalance: student.balance,
      student: {
        id: student._id,
        name: student.name,
        username: student.username,
        phone: student.phone,
        balance: student.balance
      },
      transaction: rechargeTx
    });
  } catch (error) {
    next(error);
  }
});

app.post("/order/create", async (req, res, next) => {
  try {
    const activePending = await getActivePendingOrder();
    if (activePending) {
      const remainingSeconds = Math.max(
        0,
        Math.floor((new Date(activePending.expiresAt).getTime() - Date.now()) / 1000)
      );
      return res.status(409).json({
        message: "Only one pending order is allowed.",
        pendingOrder: activePending,
        remainingSeconds
      });
    }

    const items = Array.isArray(req.body.items) ? req.body.items : [];
    if (items.length === 0) {
      return res.status(400).json({ message: "At least one food item is required." });
    }

    const normalizedItems = [];
    let totalAmount = 0;

    for (const row of items) {
      const qty = Number(row.qty);
      if (!row.foodId || !Number.isInteger(qty) || qty <= 0) {
        return res.status(400).json({ message: "Each item must include foodId and qty > 0." });
      }

      const food = await Food.findOne({ _id: row.foodId, isActive: true });
      if (!food) {
        return res.status(404).json({ message: "One or more selected food items were not found." });
      }

      const lineTotal = food.price * qty;
      totalAmount += lineTotal;
      normalizedItems.push({
        foodId: food._id,
        name: food.name,
        price: food.price,
        qty,
        lineTotal
      });
    }

    const expiresAt = new Date(Date.now() + 30 * 1000);
    const order = await PendingOrder.create({
      items: normalizedItems,
      totalAmount,
      status: "pending",
      expiresAt
    });

    res.status(201).json({
      message: "Order finalized. OLED can now display amount and wait for RFID.",
      oledText: `PAY Rs ${totalAmount} - SCAN RFID`,
      order
    });
  } catch (error) {
    next(error);
  }
});

app.get("/order/pending", async (_req, res, next) => {
  try {
    const order = await getActivePendingOrder();
    if (!order) {
      return res.status(404).json({ message: "No active pending order." });
    }

    const remainingSeconds = Math.max(
      0,
      Math.floor((new Date(order.expiresAt).getTime() - Date.now()) / 1000)
    );

    res.json({ order, remainingSeconds });
  } catch (error) {
    next(error);
  }
});

app.post("/order/cancel", async (req, res, next) => {
  try {
    const order = await getActivePendingOrder();
    if (!order) {
      return res.status(404).json({ message: "No active pending order to cancel." });
    }

    order.status = "cancelled";
    order.cancelledAt = new Date();
    order.cancelReason = String(req.body.reason || "Cancelled by admin");
    await order.save();

    res.json({ message: "Pending order cancelled." });
  } catch (error) {
    next(error);
  }
});

app.get("/recharges/history", async (req, res, next) => {
  try {
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const recharges = await RechargePayment.find({})
      .sort({ createdAt: -1 })
      .limit(limit);

    res.json({ recharges });
  } catch (error) {
    next(error);
  }
});

app.post("/rfid/validate", async (req, res, next) => {
  try {
    const uid = String(req.body.uid || "").trim().toUpperCase();
    if (!uid) {
      return res.status(400).json({ message: "RFID uid is required." });
    }

    latestRfidScan = {
      uid,
      scannedAt: new Date(),
      source: "rfid_validate"
    };

    const order = await getActivePendingOrder();
    if (!order) {
      return res.status(404).json({ message: "No active pending order. Create order first." });
    }

    const student = await Student.findOne({ rfid_uid: uid });
    if (!student) {
      order.status = "cancelled";
      order.cancelledAt = new Date();
      order.cancelReason = "Invalid card scanned";
      await order.save();

      return res.status(400).json({
        message: "RFID card not registered.",
        status: "invalid_card",
        orderReset: true,
        uid
      });
    }

    latestRfidScan = {
      uid,
      scannedAt: new Date(),
      source: "rfid_validate",
      studentId: String(student._id),
      studentName: student.name,
      studentUsername: student.username
    };

    return res.json({
      message: "RFID validated. Submit scan from dashboard to deduct balance.",
      status: "valid",
      uid,
      student: {
        id: student._id,
        name: student.name,
        username: student.username,
        rfid_uid: student.rfid_uid,
        phone: student.phone,
        balance: student.balance
      },
      order: {
        id: order._id,
        totalAmount: order.totalAmount,
        expiresAt: order.expiresAt
      }
    });
  } catch (error) {
    next(error);
  }
});

app.post("/balance/deduct", async (req, res, next) => {
  try {
    const uid = String(req.body.uid || "").trim();
    const amount = Number(req.body.amount);

    if (!uid || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ message: "uid and amount > 0 are required." });
    }

    const student = await Student.findOne({ rfid_uid: uid });
    if (!student) {
      return res.status(404).json({ message: "Student not found for this RFID." });
    }

    if (student.balance < amount) {
      return res.status(400).json({
        message: "Insufficient balance.",
        availableBalance: student.balance,
        requiredAmount: amount
      });
    }

    student.balance -= amount;
    await student.save();

    const tx = await Transaction.create({
      studentId: student._id,
      studentName: student.name,
      username: student.username,
      rfid_uid: student.rfid_uid,
      items: [],
      totalAmount: amount,
      status: "manual_deduct",
      message: "Manual balance deduction API",
      remainingBalance: student.balance,
      source: "balance_deduct_api"
    });

    res.json({
      message: "Balance deducted successfully.",
      transaction: tx,
      remainingBalance: student.balance
    });
  } catch (error) {
    next(error);
  }
});

app.post("/sms/send", async (req, res, next) => {
  try {
    const phone = String(req.body.phone || "").trim();
    const message = String(req.body.message || "").trim();

    if (!phone || !message) {
      return res.status(400).json({ message: "phone and message are required." });
    }

    const smsResult = await sendSmsViaGsm(phone, message);
    res.json({ message: "SMS sent.", smsResult });
  } catch (error) {
    next(error);
  }
});

app.post("/rfid/scan", async (req, res, next) => {
  try {
    const uid = String(req.body.uid || "").trim();
    if (!uid) {
      return res.status(400).json({ message: "RFID uid is required." });
    }

    latestRfidScan = {
      uid: uid.toUpperCase(),
      scannedAt: new Date(),
      source: "rfid_scan"
    };

    const order = await getActivePendingOrder();
    if (!order) {
      return res.status(404).json({ message: "No active pending order. Create order first." });
    }

    const student = await Student.findOne({ rfid_uid: uid.toUpperCase() });
    if (!student) {
      order.status = "cancelled";
      order.cancelledAt = new Date();
      order.cancelReason = "Invalid card submitted";
      await order.save();

      return res.status(400).json({
        message: "RFID card not registered.",
        status: "invalid_card",
        uid,
        orderReset: true
      });
    }

    if (student.balance < order.totalAmount) {
      const failedTx = await Transaction.create({
        studentId: student._id,
        studentName: student.name,
        username: student.username,
        rfid_uid: student.rfid_uid,
        items: order.items,
        totalAmount: order.totalAmount,
        status: "failed_insufficient_balance",
        message: "Insufficient balance for pending order.",
        remainingBalance: student.balance,
        source: "rfid_scan"
      });

      return res.status(400).json({
        message: "Insufficient balance.",
        requiredAmount: order.totalAmount,
        availableBalance: student.balance,
        student: {
          name: student.name,
          rfid_uid: student.rfid_uid,
          phone: student.phone,
          balance: student.balance
        },
        transaction: failedTx
      });
    }

    student.balance -= order.totalAmount;
    await student.save();

    const adminAccount = await AdminAccount.findOneAndUpdate(
      { key: "main" },
      {
        $setOnInsert: {
          key: "main",
          name: "Canteen Admin"
        },
        $inc: {
          balance: order.totalAmount,
          totalReceived: order.totalAmount
        }
      },
      { new: true, upsert: true }
    );

    const successTx = await Transaction.create({
      studentId: student._id,
      studentName: student.name,
      username: student.username,
      rfid_uid: student.rfid_uid,
      items: order.items,
      totalAmount: order.totalAmount,
      status: "success",
      message: "RFID payment successful.",
      remainingBalance: student.balance,
      source: "rfid_scan"
    });

    const subtotal = order.items.reduce((sum, item) => sum + Number(item.lineTotal || 0), 0);
    const gst = 0;
    const discount = 0;
    const grandTotal = order.totalAmount;
    const smsBody = formatSmsMessage({
      receiptNo: String(successTx._id).slice(-6).toUpperCase(),
      orderId: String(order._id),
      customerName: student.name,
      items: order.items,
      subtotal,
      gst,
      discount,
      grandTotal,
      transactionId: String(successTx._id),
      paymentMethod: "RFID Wallet",
      timestamp: successTx.createdAt
    });
    const smsResult = await sendSmsViaGsm(student.phone, smsBody);

    order.status = "paid";
    order.paidAt = new Date();
    order.paymentStudentId = student._id;
    order.paymentUID = uid;
    await order.save();

    res.json({
      message: "Payment successful.",
      deducted: order.totalAmount,
      remainingBalance: student.balance,
      student: {
        name: student.name,
        rfid_uid: student.rfid_uid,
        phone: student.phone,
        balance: student.balance
      },
      adminAccount: {
        name: adminAccount.name,
        balance: adminAccount.balance,
        totalReceived: adminAccount.totalReceived
      },
      transaction: successTx,
      receipt: {
        receiptNo: String(successTx._id).slice(-6).toUpperCase(),
        orderId: String(order._id),
        transactionId: String(successTx._id),
        customer: student.name,
        items: order.items,
        subtotal,
        gst,
        discount,
        grandTotal,
        status: "PAID",
        dateTime: successTx.createdAt
      },
      sms: smsResult
    });
  } catch (error) {
    next(error);
  }
});

app.post("/rfid/capture", (req, res) => {
  const uid = String(req.body.uid || "").trim();
  const source = String(req.body.source || "manual").trim();

  if (!uid) {
    return res.status(400).json({ message: "RFID uid is required." });
  }

  latestRfidScan = {
    uid: uid.toUpperCase(),
    scannedAt: new Date(),
    source: source || "manual"
  };

  return res.json({ message: "RFID UID captured.", latestRfidScan });
});

app.get("/rfid/latest", (_req, res) => {
  res.json({ latestRfidScan });
});

app.use(express.static(path.join(__dirname)));

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.use((error, _req, res, _next) => {
  console.error(error);
  if (error.name === "CastError") {
    return res.status(400).json({ message: "Invalid ID format." });
  }
  if (error && error.code === 11000) {
    if (error.keyPattern && error.keyPattern.phone) {
      return res.status(409).json({ message: "Phone number already registered." });
    }
    if (error.keyPattern && error.keyPattern.username) {
      return res.status(409).json({ message: "Username already exists." });
    }
    if (error.keyPattern && error.keyPattern.rfid_uid) {
      return res.status(409).json({ message: "RFID UID already registered." });
    }
    return res.status(409).json({ message: "Duplicate data conflict." });
  }
  res.status(500).json({ message: "Server error", detail: error.message });
});

async function startServer() {
  const port = Number(process.env.PORT) || 4000;
  const mongoUri =
    process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/canteen_management";

  await mongoose.connect(mongoUri);
  await seedDefaults();

  app.listen(port, () => {
    console.log(`Server running on http://localhost:${port}`);
  });
}

startServer().catch((error) => {
  console.error("Failed to start server", error);
  process.exit(1);
});

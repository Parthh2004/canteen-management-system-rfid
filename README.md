# Canteen Management System (RFID + GSM)

This project now runs as a full-stack app with:

- Frontend: existing `index.html` extended with API integration
- Backend: Node.js + Express + MongoDB
- RFID payment flow: pending order -> RFID scan -> balance deduction -> SMS log

## 1) Setup

1. Install MongoDB locally or prepare your remote MongoDB cluster.
2. Copy `.env.example` to `.env` and set `MONGODB_URI` to the database you want the app to use.
3. Add Razorpay test keys in `.env`:

```env
RAZORPAY_KEY_ID=rzp_test_xxxxxxxxxxxx
RAZORPAY_KEY_SECRET=xxxxxxxxxxxxxxxxxxxx
```

4. Install dependencies:

```bash
npm install
```

5. Start server:

```bash
npm start
```

6. Open app:

- `http://localhost:4000`

## 2) Demo Credentials and RFID

- Admin login: `admin / admin123`
- Student login: `student / student123`
- Sample RFID UID: `04A1B2C3D4`

Admin login is now resolved from the `AdminAccount` document in MongoDB, so changing the admin credentials in the database changes the login.

## 3) Required APIs

### POST /payments/order
Creates Razorpay order for wallet recharge.

Request body:

```json
{
  "studentId": "<student_object_id>",
  "amount": 500
}
```

### POST /payments/verify
Verifies Razorpay signature and credits wallet balance.

Request body:

```json
{
  "paymentRecordId": "<recharge_payment_record_id>",
  "razorpay_order_id": "order_XXXXXXXX",
  "razorpay_payment_id": "pay_XXXXXXXX",
  "razorpay_signature": "<signature>"
}
```

### GET /food
Returns active food items.

### GET /students
Returns student list with balance.

### GET /transactions
Returns recent transaction history.

### POST /order/create
Creates a pending order (30 sec timeout, only one pending order allowed).

Request body:

```json
{
  "items": [
    { "foodId": "<food_object_id>", "qty": 2 },
    { "foodId": "<food_object_id>", "qty": 1 }
  ]
}
```

### POST /rfid/scan
RFID endpoint for ESP32 (or dashboard test input).

Request body:

```json
{
  "uid": "04A1B2C3D4"
}
```

### POST /balance/deduct
Manual deduction endpoint.

Request body:

```json
{
  "uid": "04A1B2C3D4",
  "amount": 50
}
```

### POST /sms/send
Manual SMS endpoint.

Request body:

```json
{
  "phone": "9876543210",
  "message": "Canteen Payment Successful\nDeducted: Rs 50\nRemaining Balance: Rs 850"
}
```

## 4) Extra Admin APIs used by frontend

- `POST /food` add item
- `PUT /food/:id` update item price/name
- `DELETE /food/:id` soft delete item
- `GET /order/pending` current pending order
- `POST /order/cancel` cancel pending order
- `POST /students/login` student login

## 5) RFID + Hardware Integration Notes

- ESP32 should call `POST /rfid/scan` with scanned `uid`.
- Backend responds with success/failure and remaining balance.
- SMS sending is currently implemented as SIM800L mock logging in server console (`sendSmsViaGsm`).
- Replace the function with real AT command logic or your GSM serial integration.

## 6) Implemented Rules

- Only one pending order at a time
- Pending order timeout after 30 seconds
- Cancel order support
- Insufficient balance handling
- Transaction persistence in MongoDB
- Wallet recharge with Razorpay checkout
- Payment signature verification before balance credit
- Idempotent recharge protection using payment reference checks

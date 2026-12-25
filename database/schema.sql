-- database/schema.sql
-- Online Restaurant Management and Food Ordering System
-- WARNING: running this file deletes old tables and creates them again.

CREATE DATABASE IF NOT EXISTS restaurant_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE restaurant_db;

SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS notifications, complaints, feedback, refunds, invoices, deliveries,
  payments, order_items, orders, reservations, dining_tables, recipe_items,
  stock_movements, stock_purchases, ingredients, suppliers, food_items, categories,
  settings, users, roles;
SET FOREIGN_KEY_CHECKS = 1;

-- ------------------------------------------------------------
-- 1. ROLES AND USERS
-- ------------------------------------------------------------
CREATE TABLE roles (
  id TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(30) NOT NULL UNIQUE,
  label VARCHAR(50) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  role_id TINYINT UNSIGNED NOT NULL,
  first_name VARCHAR(50) NOT NULL,
  last_name VARCHAR(50) NOT NULL,
  email VARCHAR(120) NOT NULL UNIQUE,
  phone VARCHAR(20) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  address VARCHAR(255) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_blocked TINYINT(1) NOT NULL DEFAULT 0,
  blocked_reason VARCHAR(255) NULL,
  accepted_terms TINYINT(1) NOT NULL DEFAULT 0,
  last_login DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles(id)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 2. MENU
-- ------------------------------------------------------------
CREATE TABLE categories (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL UNIQUE,
  slug VARCHAR(60) NOT NULL UNIQUE,
  description VARCHAR(200) NULL,
  image VARCHAR(150) NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1
) ENGINE=InnoDB;

CREATE TABLE food_items (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  category_id INT UNSIGNED NOT NULL,
  name VARCHAR(100) NOT NULL,
  description TEXT NULL,
  ingredients_text VARCHAR(255) NULL,
  price DECIMAL(10,2) NOT NULL,
  prep_minutes INT NOT NULL DEFAULT 30,        -- estimated delivery/preparation time
  image VARCHAR(150) NULL,
  is_available TINYINT(1) NOT NULL DEFAULT 1,  -- switched by the admin
  stock_blocked TINYINT(1) NOT NULL DEFAULT 0, -- switched automatically when ingredients finish
  is_featured TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_food_category FOREIGN KEY (category_id) REFERENCES categories(id)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 3. INVENTORY
-- ------------------------------------------------------------
CREATE TABLE suppliers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  contact_person VARCHAR(100) NULL,
  phone VARCHAR(20) NULL,
  email VARCHAR(120) NULL,
  address VARCHAR(255) NULL
) ENGINE=InnoDB;

CREATE TABLE ingredients (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL UNIQUE,
  unit VARCHAR(20) NOT NULL,
  quantity DECIMAL(12,3) NOT NULL DEFAULT 0,
  reorder_level DECIMAL(12,3) NOT NULL DEFAULT 0,
  supplier_id INT UNSIGNED NULL,
  expiry_date DATE NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_ing_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- How much of each ingredient one portion of a food item needs
CREATE TABLE recipe_items (
  food_item_id INT UNSIGNED NOT NULL,
  ingredient_id INT UNSIGNED NOT NULL,
  quantity_needed DECIMAL(12,3) NOT NULL,
  PRIMARY KEY (food_item_id, ingredient_id),
  CONSTRAINT fk_recipe_food FOREIGN KEY (food_item_id) REFERENCES food_items(id) ON DELETE CASCADE,
  CONSTRAINT fk_recipe_ing FOREIGN KEY (ingredient_id) REFERENCES ingredients(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE stock_purchases (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ingredient_id INT UNSIGNED NOT NULL,
  supplier_id INT UNSIGNED NULL,
  quantity DECIMAL(12,3) NOT NULL,
  unit_cost DECIMAL(10,2) NOT NULL DEFAULT 0,
  recorded_by INT UNSIGNED NULL,
  purchased_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_purch_ing FOREIGN KEY (ingredient_id) REFERENCES ingredients(id) ON DELETE CASCADE,
  CONSTRAINT fk_purch_sup FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
  CONSTRAINT fk_purch_user FOREIGN KEY (recorded_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Every change in stock (purchase, order deduction, usage, wastage) is recorded here
CREATE TABLE stock_movements (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ingredient_id INT UNSIGNED NOT NULL,
  movement_type ENUM('purchase','usage','wastage','order','adjustment') NOT NULL,
  quantity_change DECIMAL(12,3) NOT NULL,      -- negative = stock went down
  note VARCHAR(200) NULL,
  order_id INT UNSIGNED NULL,
  user_id INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_move_ing FOREIGN KEY (ingredient_id) REFERENCES ingredients(id) ON DELETE CASCADE,
  CONSTRAINT fk_move_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 4. TABLES AND RESERVATIONS
-- ------------------------------------------------------------
CREATE TABLE dining_tables (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  table_number VARCHAR(10) NOT NULL UNIQUE,
  capacity TINYINT UNSIGNED NOT NULL,
  status ENUM('free','booked','occupied') NOT NULL DEFAULT 'free'
) ENGINE=InnoDB;

CREATE TABLE reservations (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id INT UNSIGNED NOT NULL,
  table_id INT UNSIGNED NOT NULL,
  reservation_date DATE NOT NULL,
  reservation_time TIME NOT NULL,
  guests TINYINT UNSIGNED NOT NULL,
  status ENUM('pending','confirmed','cancelled','completed') NOT NULL DEFAULT 'confirmed',
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_res_customer FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_res_table FOREIGN KEY (table_id) REFERENCES dining_tables(id) ON DELETE CASCADE,
  INDEX idx_res_date (reservation_date)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 5. ORDERS, PAYMENTS, BILLS
-- ------------------------------------------------------------
CREATE TABLE orders (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_number VARCHAR(30) NOT NULL UNIQUE,
  customer_id INT UNSIGNED NULL,               -- NULL for walk-in orders typed by a waiter
  created_by INT UNSIGNED NULL,                -- the staff member who typed a walk-in order
  order_type ENUM('dine_in','takeaway','delivery') NOT NULL,
  table_id INT UNSIGNED NULL,
  status ENUM('placed','accepted','preparing','ready','out_for_delivery','served','delivered','cancelled','failed')
    NOT NULL DEFAULT 'placed',
  subtotal DECIMAL(10,2) NOT NULL DEFAULT 0,
  discount_percent DECIMAL(5,2) NOT NULL DEFAULT 0,
  discount_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  tax_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  delivery_fee DECIMAL(10,2) NOT NULL DEFAULT 0,
  total DECIMAL(10,2) NOT NULL DEFAULT 0,
  customer_name VARCHAR(100) NOT NULL,
  customer_phone VARCHAR(20) NOT NULL,
  delivery_address VARCHAR(255) NULL,
  latitude DECIMAL(10,7) NULL,
  longitude DECIMAL(10,7) NULL,
  notes VARCHAR(255) NULL,
  estimated_minutes INT NOT NULL DEFAULT 30,
  chef_id INT UNSIGNED NULL,
  waiter_id INT UNSIGNED NULL,
  cancel_reason VARCHAR(255) NULL,
  placed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  accepted_at DATETIME NULL,
  ready_at DATETIME NULL,
  completed_at DATETIME NULL,
  CONSTRAINT fk_orders_customer FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_orders_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_orders_table FOREIGN KEY (table_id) REFERENCES dining_tables(id) ON DELETE SET NULL,
  CONSTRAINT fk_orders_chef FOREIGN KEY (chef_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_orders_waiter FOREIGN KEY (waiter_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_orders_status (status),
  INDEX idx_orders_customer (customer_id),
  INDEX idx_orders_placed (placed_at)
) ENGINE=InnoDB;

CREATE TABLE order_items (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL,
  food_item_id INT UNSIGNED NULL,
  item_name VARCHAR(100) NOT NULL,
  quantity SMALLINT UNSIGNED NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL,
  subtotal DECIMAL(10,2) NOT NULL,
  instructions VARCHAR(200) NULL,
  CONSTRAINT fk_oi_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_oi_food FOREIGN KEY (food_item_id) REFERENCES food_items(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE payments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL UNIQUE,       -- one payment per order
  method ENUM('jazzcash','easypaisa','sadapay','bank','cod','cash') NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  status ENUM('pending','paid','failed','refunded') NOT NULL DEFAULT 'pending',
  transaction_ref VARCHAR(60) NULL,
  payer_account VARCHAR(40) NULL,              -- only the masked last digits are stored
  is_demo TINYINT(1) NOT NULL DEFAULT 1,
  verified_by INT UNSIGNED NULL,
  verified_at DATETIME NULL,
  paid_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pay_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_pay_verifier FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE invoices (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL UNIQUE,
  invoice_number VARCHAR(30) NOT NULL UNIQUE,
  generated_by INT UNSIGNED NULL,
  print_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_inv_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_inv_user FOREIGN KEY (generated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE refunds (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  payment_id INT UNSIGNED NOT NULL,
  order_id INT UNSIGNED NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  reason VARCHAR(255) NOT NULL,
  processed_by INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ref_payment FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
  CONSTRAINT fk_ref_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_ref_user FOREIGN KEY (processed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 6. DELIVERY
-- ------------------------------------------------------------
CREATE TABLE deliveries (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL UNIQUE,
  rider_id INT UNSIGNED NULL,
  status ENUM('unassigned','assigned','picked_up','on_the_way','delivered','failed') NOT NULL DEFAULT 'unassigned',
  allowed_minutes INT NOT NULL DEFAULT 45,
  assigned_at DATETIME NULL,
  picked_at DATETIME NULL,
  delivered_at DATETIME NULL,
  failure_reason VARCHAR(255) NULL,
  cash_collected DECIMAL(10,2) NOT NULL DEFAULT 0,
  cash_handed_over TINYINT(1) NOT NULL DEFAULT 0,
  handed_over_at DATETIME NULL,
  latitude DECIMAL(10,7) NULL,                 -- rider's live location
  longitude DECIMAL(10,7) NULL,
  location_updated_at DATETIME NULL,
  CONSTRAINT fk_del_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_del_rider FOREIGN KEY (rider_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 7. FEEDBACK AND COMPLAINTS
-- ------------------------------------------------------------
CREATE TABLE feedback (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL UNIQUE,       -- one review per order
  customer_id INT UNSIGNED NOT NULL,
  food_rating TINYINT UNSIGNED NOT NULL,
  service_rating TINYINT UNSIGNED NOT NULL,
  management_rating TINYINT UNSIGNED NOT NULL,
  comment TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_fb_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_fb_customer FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE complaints (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id INT UNSIGNED NOT NULL,
  order_id INT UNSIGNED NULL,
  subject VARCHAR(150) NOT NULL,
  message TEXT NOT NULL,
  status ENUM('open','in_review','resolved') NOT NULL DEFAULT 'open',
  admin_reply TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at DATETIME NULL,
  CONSTRAINT fk_cmp_customer FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_cmp_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 8. NOTIFICATIONS AND SETTINGS
-- ------------------------------------------------------------
CREATE TABLE notifications (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  target_role VARCHAR(30) NULL,                -- e.g. 'chef' (everyone with that role sees it)
  user_id INT UNSIGNED NULL,                   -- or one specific user
  order_id INT UNSIGNED NULL,
  message VARCHAR(255) NOT NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_notif_role (target_role, is_read),
  INDEX idx_notif_user (user_id, is_read)
) ENGINE=InnoDB;

CREATE TABLE settings (
  setting_key VARCHAR(50) PRIMARY KEY,
  setting_value VARCHAR(500) NOT NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 9. REQUIRED STARTING DATA (roles and settings)
-- ------------------------------------------------------------
INSERT INTO roles (name, label) VALUES
  ('customer', 'Customer'),
  ('admin', 'Admin'),
  ('chef', 'Chef'),
  ('waiter', 'Waiter'),
  ('rider', 'Delivery Rider'),
  ('inventory', 'Inventory Manager'),
  ('billing', 'Billing Staff');

INSERT INTO settings (setting_key, setting_value) VALUES
  ('restaurant_name', 'Spice Garden Restaurant'),
  ('restaurant_phone', '042-111-000-111'),
  ('restaurant_address', '12 Main Boulevard, Lahore'),
  ('open_time', '09:00'),
  ('close_time', '24:00'),
  ('enforce_opening_hours', '1'),
  ('weekend_discount_percent', '40'),
  ('tax_percent', '5'),
  ('delivery_fee', '150'),
  ('demo_payment_mode', '1'),
  ('gateway_jazzcash', '1'),
  ('gateway_easypaisa', '1'),
  ('gateway_sadapay', '1'),
  ('gateway_bank', '1'),
  ('gateway_cod', '1'),
  ('policy_text', 'By using this website you agree to our Privacy Policy, Terms and Conditions and Cookie Policy.');
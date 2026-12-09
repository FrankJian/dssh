-- Only for a disposable synthetic MySQL/MariaDB fixture, never a user database.
-- Test credentials below are public synthetic values, not real secrets.
-- Enable performance_schema at server startup (especially MariaDB) for nonce checks.
CREATE DATABASE IF NOT EXISTS dssh_synthetic;
CREATE USER IF NOT EXISTS 'dssh_synthetic'@'%' IDENTIFIED BY 'dssh_synthetic';
CREATE USER IF NOT EXISTS 'dssh_no_attrs'@'%' IDENTIFIED BY 'dssh_synthetic';
GRANT ALL ON dssh_synthetic.* TO 'dssh_synthetic'@'%';
GRANT SELECT ON performance_schema.session_connect_attrs TO 'dssh_synthetic'@'%';
GRANT ALL ON dssh_synthetic.* TO 'dssh_no_attrs'@'%';
SET GLOBAL log_bin_trust_function_creators=1;

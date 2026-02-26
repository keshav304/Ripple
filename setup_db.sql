-- Create ripple user 
CREATE USER ripple CREATEDB;

-- Set password for ripple user
ALTER USER ripple WITH PASSWORD 'ripple_dev_local';

-- Create ripple database owned by ripple user
CREATE DATABASE ripple OWNER ripple;

-- Grant all privileges on ripple database to ripple user
GRANT ALL PRIVILEGES ON DATABASE ripple TO ripple;

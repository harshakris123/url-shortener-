import { PrismaClient } from "@prisma/client";

// Single shared Prisma instance — avoids exhausting DB connections
// by creating a new client on every request/import.
const prisma = new PrismaClient();

export default prisma;

/*
  Warnings:

  - You are about to drop the `order_comments` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE `order_comments` DROP FOREIGN KEY `order_comments_order_id_fkey`;

-- DropForeignKey
ALTER TABLE `order_comments` DROP FOREIGN KEY `order_comments_user_id_fkey`;

-- DropTable
DROP TABLE `order_comments`;

-- CreateTable
CREATE TABLE `order_operation_comments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `operation_id` INTEGER NOT NULL,
    `user_id` VARCHAR(36) NULL,
    `comment` TEXT NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `order_operation_comments_operation_id_created_at_idx`(`operation_id`, `created_at`),
    INDEX `order_operation_comments_user_id_idx`(`user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `order_operation_comments` ADD CONSTRAINT `order_operation_comments_operation_id_fkey` FOREIGN KEY (`operation_id`) REFERENCES `order_operations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `order_operation_comments` ADD CONSTRAINT `order_operation_comments_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

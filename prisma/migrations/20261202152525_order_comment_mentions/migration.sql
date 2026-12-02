-- AlterTable
ALTER TABLE `notifications` ADD COLUMN `actor_user_id` VARCHAR(36) NULL,
    ADD COLUMN `target_user_id` VARCHAR(36) NULL;

-- CreateIndex
CREATE INDEX `notifications_target_user_id_idx` ON `notifications`(`target_user_id`);

-- CreateIndex
CREATE INDEX `notifications_actor_user_id_idx` ON `notifications`(`actor_user_id`);

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_target_user_id_fkey` FOREIGN KEY (`target_user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_actor_user_id_fkey` FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

from __future__ import annotations

from django.core.management.base import BaseCommand

from chat.demo_status import build_demo_status


class Command(BaseCommand):
    help = "只读检查演示账号公钥、好友与群组成员公钥是否就绪。"

    def handle(self, *args, **options):
        status = build_demo_status()

        self.stdout.write(
            f"{'username':<24} {'public_key_len':>14} "
            f"{'friend_count':>13} {'group_count':>12}"
        )
        self.stdout.write("-" * 68)
        for user in status["users"]:
            self.stdout.write(
                f"{user['username']:<24} {user['public_key_len']:>14} "
                f"{user['friend_count']:>13} {user['group_count']:>12}"
            )

        self.stdout.write("")
        self.stdout.write("群组缺失公钥：")
        missing_groups = [
            group for group in status["groups"] if group["missing_members"]
        ]
        if not status["groups"]:
            self.stdout.write("  (没有群组)")
        elif not missing_groups:
            self.stdout.write("  (无)")
        else:
            for group in missing_groups:
                self.stdout.write(
                    f"  {group['name']} -> {', '.join(group['missing_members'])}"
                )

        self.stdout.write("")
        if status["ready"]:
            self.stdout.write("READY")
            return

        # SystemExit keeps NOT READY as the final stdout line while still
        # returning a non-zero exit code (CommandError would add an extra line).
        self.stdout.write("NOT READY")
        raise SystemExit(1)

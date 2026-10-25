from django.apps import AppConfig


class ChatConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "chat"
    verbose_name = "Chat"

    def ready(self) -> None:
        # Registers the post_save hook that creates a Profile for every user.
        from . import signals  # noqa: F401

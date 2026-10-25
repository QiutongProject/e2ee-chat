from django.conf import settings
from django.db.models.signals import post_save
from django.dispatch import receiver

from .models import Profile


@receiver(post_save, sender=settings.AUTH_USER_MODEL, dispatch_uid="chat.create_profile")
def create_profile(sender, instance, created: bool, **kwargs) -> None:
    if created:
        # Use user_id rather than the instance: passing the User object would
        # populate the reverse one-to-one cache with this empty profile and
        # later writes through another instance would look stale.
        Profile.objects.get_or_create(user_id=instance.pk)

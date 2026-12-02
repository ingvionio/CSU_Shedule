from fastapi import APIRouter

from app.api.v1 import admin, android_ota, auth, exams, feedback, homework, imports, me, messages, notes, product, public

api_router = APIRouter()
api_router.include_router(public.router, tags=["public"])
api_router.include_router(android_ota.router, tags=["android-ota"])
api_router.include_router(auth.router, tags=["auth"])
api_router.include_router(me.router, tags=["student"])
api_router.include_router(messages.router, tags=["student", "messages"])
api_router.include_router(messages.admin_router, tags=["admin", "messages"])
api_router.include_router(homework.router, tags=["student", "homework"])
api_router.include_router(notes.router, tags=["student", "notes"])
api_router.include_router(homework.admin_router, tags=["admin", "homework"])
api_router.include_router(admin.router, tags=["admin"])
api_router.include_router(imports.router, tags=["admin", "imports"])
api_router.include_router(feedback.router, tags=["feedback"])
api_router.include_router(feedback.admin_router, tags=["admin", "feedback"])
api_router.include_router(product.router, tags=["product"])
api_router.include_router(product.product_router, tags=["product"])

api_router.include_router(exams.admin_router, tags=["admin", "exams"])

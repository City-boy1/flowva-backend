ALTER TABLE "User" ADD COLUMN "isCreatorVerified" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "FileType" (
  "id" TEXT NOT NULL,
  "extension" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "iconUrl" TEXT,
  "iconKey" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FileType_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FileType_extension_key" ON "FileType"("extension");
CREATE INDEX "FileType_category_sortOrder_idx" ON "FileType"("category", "sortOrder");

INSERT INTO "FileType" ("id","extension","name","category","iconKey","sortOrder","updatedAt") VALUES
('ft_psd','PSD','Photoshop Document','Desktop','adobe-photoshop',1,NOW()),
('ft_psb','PSB','Photoshop Large Document','Desktop','adobe-photoshop',2,NOW()),
('ft_ai','AI','Illustrator Vector','Desktop','adobe-illustrator',3,NOW()),
('ft_indd','INDD','InDesign Document','Desktop','adobe-indesign',4,NOW()),
('ft_cdr','CDR','CorelDRAW Vector','Desktop','coreldraw',5,NOW()),
('ft_afdesign','AFDESIGN','Affinity Designer','Desktop','affinity',6,NOW()),
('ft_afphoto','AFPHOTO','Affinity Photo Layer','Desktop','affinity',7,NOW()),
('ft_sketch','SKETCH','Sketch App Design','Desktop','sketch',8,NOW()),
('ft_fig','FIG','Figma File','Desktop','figma',9,NOW()),
('ft_aep','AEP','After Effects Project','Desktop','adobe-after-effects',10,NOW()),
('ft_prproj','PRPROJ','Premiere Pro Project','Desktop','adobe-premiere-pro',11,NOW()),
('ft_drp','DRP','DaVinci Resolve Project','Desktop','davinci-resolve',12,NOW()),
('ft_fcpxml','FCPXML','Final Cut XML Sequence','Desktop','final-cut-pro',13,NOW()),
('ft_blend','BLEND','Blender 3D Project','Desktop','blender',14,NOW()),
('ft_c4d','C4D','Cinema 4D Project','Desktop','cinema-4d',15,NOW()),
('ft_max','MAX','3ds Max Scene','Desktop','3ds-max',16,NOW()),
('ft_ma','MA','Maya ASCII Scene','Desktop','maya',17,NOW()),
('ft_fla','FLA','Animate Project','Desktop','adobe-animate',18,NOW()),
('ft_spine','SPINE','Spine 2D Rig','Desktop','spine',19,NOW()),
('ft_pdf','PDF','Portable Document','Desktop','adobe-acrobat',20,NOW()),
('ft_glb','GLB','Binary glTF 3D Asset','Desktop','gltf',21,NOW()),
('ft_fbx','FBX','Autodesk FBX 3D','Desktop','autodesk',22,NOW()),
('ft_plp','PLP','PixelLab Project','Mobile apps','pixellab',23,NOW()),
('ft_ibis','IBIS','IbisPaint Art File','Mobile apps','ibispaint',24,NOW()),
('ft_pxd','PXD','PicsArt / PixelLab — PicsArt PXD','Mobile apps','picsart',25,NOW()),
('ft_godaddy','GODADDY STUDIO','GoDaddy Studio Project','Mobile apps','godaddy-studio',26,NOW()),
('ft_alight','ALIGHT','Alight Motion Project','Mobile apps','alight-motion',27,NOW()),
('ft_kmproject','KMPROJECT','KineMaster Video Project','Mobile apps','kinemaster',28,NOW()),
('ft_vnproj','VNPROJ','VN Editor Project','Mobile apps','vn-editor',29,NOW()),
('ft_capcut','CAPCUT','CapCut Project','Mobile apps','capcut',30,NOW());
